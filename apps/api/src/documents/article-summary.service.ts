import { Injectable } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";
import { errorMessage } from "../common/errors";
import { LlmService } from "../llm/llm.service";

export interface ArticleSummaryCandidate {
  documentId: string;
  contentVersion: number;
  title: string;
  contentMarkdown: string;
}

export interface ArticleSummaryStats {
  ready: number;
  failed: number;
  stale: number;
}

const SYSTEM_PROMPT = `你是一名市场情报编辑。请根据公众号文章正文生成时间线用的中文简要信息。
要求：
1. 用 2 至 3 句、80 至 160 个汉字概括核心主题、关键事实或变化，以及可能的行业/商业意义；
2. 只依据原文，不补充未经原文支持的事实；
3. 不重复文章标题，不使用 Markdown、列表、标签或“摘要：”等前缀；
4. 直接输出简要信息正文。`;

@Injectable()
export class ArticleSummaryService {
  constructor(
    private readonly db: PostgresService,
    private readonly llm: LlmService,
  ) {}

  async generateAndStore(candidate: ArticleSummaryCandidate): Promise<keyof ArticleSummaryStats> {
    try {
      const result = await this.llm.complete(
        SYSTEM_PROMPT,
        `文章标题：${candidate.title}\n\n文章正文：\n${candidate.contentMarkdown.slice(0, 16000)}`,
      );
      const summary = this.normalize(result.content);
      if (!summary) throw new Error("大模型返回了空摘要");
      const updated = await this.db.query(
        `UPDATE documents SET summary=$3, summary_status='ready', summary_model=$4,
           summary_generated_at=now(), summary_content_version=$2, summary_error=NULL,
           updated_at=now()
         WHERE id=$1 AND content_version=$2`,
        [candidate.documentId, candidate.contentVersion, summary, result.model],
      );
      return updated.rowCount ? "ready" : "stale";
    } catch (error) {
      const updated = await this.db.query(
        `UPDATE documents SET summary=NULL, summary_status='failed', summary_model=NULL,
           summary_generated_at=NULL, summary_content_version=$2, summary_error=$3,
           updated_at=now()
         WHERE id=$1 AND content_version=$2`,
        [candidate.documentId, candidate.contentVersion, errorMessage(error).slice(0, 1000)],
      );
      return updated.rowCount ? "failed" : "stale";
    }
  }

  async generateAndStoreMany(
    candidates: ArticleSummaryCandidate[],
    concurrency = 3,
    onProgress?: (stats: ArticleSummaryStats, completed: number, total: number) => void,
  ) {
    const stats: ArticleSummaryStats = { ready: 0, failed: 0, stale: 0 };
    let nextIndex = 0;
    let completed = 0;
    const worker = async () => {
      while (nextIndex < candidates.length) {
        const candidate = candidates[nextIndex];
        nextIndex += 1;
        const status = await this.generateAndStore(candidate);
        stats[status] += 1;
        completed += 1;
        onProgress?.({ ...stats }, completed, candidates.length);
      }
    };
    const workerCount = Math.min(Math.max(concurrency, 1), candidates.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return stats;
  }

  private normalize(value: string) {
    return value
      .replace(/^#{1,6}\s*/u, "")
      .replace(/^(?:摘要|简要信息)\s*[：:]\s*/u, "")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 500);
  }
}
