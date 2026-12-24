import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Injectable, Logger } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";
import { ReportPeriodScope, ReportType } from "../reports/reports.types";
import { PiAgentRunner } from "./kernel/pi-agent-runner";
import type { AssistantMessage } from "./kernel/pi-loader";
import { buildReportAgentPrompts } from "./prompts/report-agent.prompts";
import { ContainerSandboxService } from "./tools/container-sandbox.service";
import { SystemToolsFactory } from "./tools/system-tools.factory";
import { WorkspaceService } from "./workspace/workspace.service";

export interface ReportAgentGenerateInput {
  tenantId: string;
  reportId: string;
  createdByUserId?: string | null;
  reportType: ReportType;
  periodScope?: ReportPeriodScope;
  suggestedTitle: string;
  systemPrompt: string;
  startIso: string;
  endIso: string;
  timezone?: string;
  currentTimeLabel: string;
  groupIds: string[];
  groupNames: string[];
  maxDocuments: number;
}

export interface ReportAgentGenerateResult {
  contentMarkdown: string;
  model: string;
  documentCount: number;
  sourceCount: number;
  turns: number;
}

export const DEFAULT_REPORT_AGENT_TIMEOUT_MS = 30 * 60_000;
const MIN_REPORT_AGENT_TIMEOUT_MS = 30_000;

/**
 * 研报是后台多轮 Agent 任务，单轮 LLM 耗时会随推理服务排队而大幅波动。
 * 因此默认给予 30 分钟总预算，并允许通过 REPORT_AGENT_TIMEOUT_MS 覆盖。
 */
export function resolveReportAgentTimeoutMs(
  raw: string | undefined = process.env.REPORT_AGENT_TIMEOUT_MS,
): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_REPORT_AGENT_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_REPORT_AGENT_TIMEOUT_MS;
  return Math.max(Math.trunc(parsed), MIN_REPORT_AGENT_TIMEOUT_MS);
}

function extractAssistantText(message: AssistantMessage | null): string {
  if (!message) return "";
  const parts: string[] = [];
  for (const block of message.content ?? []) {
    if (block.type === "text" && block.text?.trim()) {
      parts.push(block.text.trim());
    }
  }
  return parts.join("\n\n").trim();
}

@Injectable()
export class ReportAgentService {
  private readonly logger = new Logger(ReportAgentService.name);

  constructor(
    private readonly db: PostgresService,
    private readonly runner: PiAgentRunner,
    private readonly workspace: WorkspaceService,
    private readonly systemTools: SystemToolsFactory,
    private readonly containerSandbox: ContainerSandboxService,
  ) {}

  async generateReport(input: ReportAgentGenerateInput): Promise<ReportAgentGenerateResult> {
    const probe = this.containerSandbox.probeRuntime();
    if (!probe.available || !probe.runtime) {
      throw new Error(`容器沙箱不可用：${probe.reason ?? "未知原因"}`);
    }

    const runKey = `rptjob_${input.reportId}`;
    const sessionWorkspace = await this.workspace.ensureWorkspace({
      tenantId: input.tenantId,
      conversationId: runKey,
      canWriteReports: false,
      currentTimeLabel: input.currentTimeLabel,
    });

    let model = "";
    const timeoutMs = resolveReportAgentTimeoutMs();
    const startedAt = Date.now();
    let finishedTurns = 0;
    let lastToolName = "";
    let lastToolDurationMs: number | undefined;
    this.logger.log(
      `Report agent started (${input.reportId}): timeoutMs=${timeoutMs}, maxDocuments=${input.maxDocuments}`,
    );
    try {
      const tools = this.systemTools.create({
        runContext: {
          tenantId: input.tenantId,
          userId: input.createdByUserId ?? undefined,
          conversationId: runKey,
          canWriteReports: false,
          workspaceDir: sessionWorkspace.rootDir,
          bridgeDir: sessionWorkspace.bridgeDir,
          guard: sessionWorkspace.guard,
          getModel: () => model,
        },
      });

      const { systemPrompt, userPrompt } = buildReportAgentPrompts({
        reportType: input.reportType,
        periodScope: input.periodScope,
        suggestedTitle: input.suggestedTitle,
        userReportPrompt: input.systemPrompt,
        startIso: input.startIso,
        endIso: input.endIso,
        timezone: input.timezone,
        currentTimeLabel: input.currentTimeLabel,
        groupIds: input.groupIds,
        groupNames: input.groupNames,
        maxDocuments: input.maxDocuments,
      });

      const runResult = await this.runner.run({
        systemPrompt,
        history: [],
        userPrompt,
        tools,
        preferStreaming: false,
        timeoutMs,
        onEvent: (event) => {
          if (event.type === "message_end" && event.message.role === "assistant") {
            const m = event.message.model;
            if (m && m !== "configured-llm") {
              model = m;
            }
          }
          if (event.type === "tool_execution_end") {
            lastToolName = event.toolName;
            lastToolDurationMs = event.durationMs;
            this.logger.log(
              `Report agent tool finished (${input.reportId}): tool=${event.toolName}, ` +
                `durationMs=${event.durationMs === undefined ? "unknown" : Math.round(event.durationMs)}, ` +
                `isError=${event.isError}, elapsedMs=${Date.now() - startedAt}`,
            );
          }
          if (event.type === "turn_end" && event.message.role === "assistant") {
            finishedTurns += 1;
            this.logger.log(
              `Report agent turn finished (${input.reportId}): turn=${finishedTurns}, ` +
                `stopReason=${event.message.stopReason}, elapsedMs=${Date.now() - startedAt}`,
            );
          }
        },
      });

      if (runResult.model && runResult.model !== "configured-llm") {
        model = runResult.model;
      }
      if (runResult.timedOut) {
        this.logger.warn(
          `Report agent timed out (${input.reportId}): timeoutMs=${timeoutMs}, elapsedMs=${Date.now() - startedAt}, ` +
            `turns=${runResult.turns}, lastTool=${lastToolName || "none"}, ` +
            `lastToolDurationMs=${lastToolDurationMs === undefined ? "unknown" : Math.round(lastToolDurationMs)}`,
        );
        throw new Error("报告生成超时，请缩小统计范围或稍后重试");
      }
      if (runResult.aborted) {
        throw new Error("报告生成任务已中止");
      }
      if (runResult.errorMessage) {
        throw new Error(runResult.errorMessage);
      }

      const draftContent = await this.readDraftMarkdown(sessionWorkspace.rootDir);
      const fallbackContent = extractAssistantText(runResult.finalAssistantMessage);
      const contentMarkdown = (draftContent || fallbackContent).trim();
      if (!contentMarkdown) {
        throw new Error("Agent 未产出有效报告正文，请检查模型与沙箱配置后重试");
      }

      const documentIds = await this.resolveUsedDocumentIds(
        sessionWorkspace.rootDir,
        contentMarkdown,
      );
      const { documentCount, sourceCount } = await this.countVerifiedDocuments(
        input.tenantId,
        documentIds,
      );
      this.logger.log(
        `Report agent finished (${input.reportId}): elapsedMs=${Date.now() - startedAt}, ` +
          `turns=${runResult.turns}, documentCount=${documentCount}, sourceCount=${sourceCount}`,
      );

      return {
        contentMarkdown,
        model: model || "agent",
        documentCount,
        sourceCount,
        turns: runResult.turns,
      };
    } finally {
      await this.containerSandbox
        .destroyConversationContainer(input.tenantId, runKey)
        .catch((error) => {
          this.logger.warn(
            `Failed to destroy report agent container (${runKey}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
      await this.workspace.removeWorkspace(input.tenantId, runKey).catch((error) => {
        this.logger.warn(
          `Failed to clean report agent workspace (${runKey}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }
  }

  private async readDraftMarkdown(workspaceDir: string): Promise<string> {
    try {
      const text = await fs.readFile(path.join(workspaceDir, "reports", "draft.md"), "utf8");
      return text.trim();
    } catch {
      return "";
    }
  }

  private async resolveUsedDocumentIds(
    workspaceDir: string,
    contentMarkdown: string,
  ): Promise<string[]> {
    // 1. Prefer explicit reports/sources.json written by the Agent
    try {
      const raw = await fs.readFile(path.join(workspaceDir, "reports", "sources.json"), "utf8");
      const parsed = JSON.parse(raw) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { documentIds?: unknown }).documentIds)
          ? (parsed as { documentIds: unknown[] }).documentIds
          : [];
      const ids = Array.from(
        new Set(
          list
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter((item) => Boolean(item) && item.length <= 64),
        ),
      ).slice(0, 200);
      return ids;
    } catch {
      // Fall through to workspace article frontmatter matching
    }

    // 2. Fallback: match materialized workspace articles whose id or title appears in the report
    const articlesDir = path.join(workspaceDir, "articles");
    let entries: string[] = [];
    try {
      entries = await fs.readdir(articlesDir);
    } catch {
      return [];
    }

    const matched: string[] = [];
    for (const file of entries) {
      if (!file.endsWith(".md")) continue;
      try {
        const text = await fs.readFile(path.join(articlesDir, file), "utf8");
        const head = text.slice(0, 1200);
        const idMatch = head.match(/^id:\s*(.+)$/m);
        const titleMatch = head.match(/^title:\s*(.+)$/m);
        const docId = idMatch?.[1]?.trim().replace(/^["']|["']$/g, "");
        const docTitle = titleMatch?.[1]?.trim().replace(/^["']|["']$/g, "");
        if (!docId) continue;
        if (
          contentMarkdown.includes(docId) ||
          (docTitle && docTitle.length >= 4 && contentMarkdown.includes(docTitle))
        ) {
          matched.push(docId);
        }
      } catch {
        // ignore unreadable article file
      }
    }
    return Array.from(new Set(matched)).slice(0, 200);
  }

  private async countVerifiedDocuments(
    tenantId: string,
    documentIds: string[],
  ): Promise<{ documentCount: number; sourceCount: number }> {
    if (!documentIds.length) {
      return { documentCount: 0, sourceCount: 0 };
    }
    const result = await this.db.query<{ document_count: number; source_count: number }>(
      `SELECT count(DISTINCT d.id)::int AS document_count,
              count(DISTINCT d.source_id)::int AS source_count
       FROM documents d
       LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
       WHERE d.id = ANY($2::varchar[])
         AND (d.owner_tenant_id = $1 OR (d.owner_tenant_id IS NULL AND ts.id IS NOT NULL))
         AND NOT EXISTS (
           SELECT 1 FROM tenant_document_exclusions ex
           WHERE ex.tenant_id = $1 AND ex.document_id = d.id
         )`,
      [tenantId, documentIds],
    );
    return {
      documentCount: result.rows[0]?.document_count ?? 0,
      sourceCount: result.rows[0]?.source_count ?? 0,
    };
  }
}
