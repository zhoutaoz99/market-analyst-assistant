import { PostgresService } from "../src/data/postgres.service";
import { ArticleSummaryService } from "../src/documents/article-summary.service";
import { LlmService } from "../src/llm/llm.service";

const candidate = {
  documentId: "document-1",
  contentVersion: 2,
  title: "行业观察",
  contentMarkdown: "行业供需变化，企业正在调整产品结构与市场策略。",
};

describe("ArticleSummaryService", () => {
  it("stores only the LLM-generated summary and its model", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }),
    } as unknown as PostgresService;
    const llm = {
      complete: jest.fn().mockResolvedValue({
        content: "摘要：供需关系正在变化，企业据此调整产品结构与市场策略。",
        model: "summary-model",
      }),
    } as unknown as LlmService;
    const service = new ArticleSummaryService(db, llm);

    await expect(service.generateAndStore(candidate)).resolves.toBe("ready");
    expect(llm.complete).toHaveBeenCalledWith(
      expect.stringContaining("市场情报编辑"),
      expect.stringContaining(candidate.contentMarkdown),
    );
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("summary_status='ready'"),
      [candidate.documentId, 2, "供需关系正在变化，企业据此调整产品结构与市场策略。", "summary-model"],
    );
  });

  it("marks summary generation as failed without replacing it with a local excerpt", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }),
    } as unknown as PostgresService;
    const llm = {
      complete: jest.fn().mockRejectedValue(new Error("LLM 暂不可用")),
    } as unknown as LlmService;
    const service = new ArticleSummaryService(db, llm);

    await expect(service.generateAndStore(candidate)).resolves.toBe("failed");
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("summary=NULL, summary_status='failed'"),
      [candidate.documentId, 2, "LLM 暂不可用"],
    );
  });

  it("reports aggregate summary progress after every completed article", async () => {
    const service = new ArticleSummaryService({} as PostgresService, {} as LlmService);
    jest.spyOn(service, "generateAndStore")
      .mockResolvedValueOnce("ready")
      .mockResolvedValueOnce("failed");
    const onProgress = jest.fn();

    await expect(service.generateAndStoreMany([candidate, { ...candidate, documentId: "document-2" }], 1, onProgress))
      .resolves.toEqual({ ready: 1, failed: 1, stale: 0 });
    expect(onProgress.mock.calls.map(([stats, completed, total]) => ({ stats, completed, total }))).toEqual([
      { stats: { ready: 1, failed: 0, stale: 0 }, completed: 1, total: 2 },
      { stats: { ready: 1, failed: 1, stale: 0 }, completed: 2, total: 2 },
    ]);
  });
});
