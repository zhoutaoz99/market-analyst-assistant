import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { NotFoundException } from "@nestjs/common";
import { AgentActorScope, AgentProgressEvent, AgentService } from "../src/agent/agent.service";
import { PiAgentRunner } from "../src/agent/kernel/pi-agent-runner";
import { ContainerSandboxService } from "../src/agent/tools/container-sandbox.service";
import { SystemToolsFactory } from "../src/agent/tools/system-tools.factory";
import { IntelBridgeRunContext, IntelBridgeService } from "../src/agent/workspace/intel-bridge.service";
import { WorkspaceService } from "../src/agent/workspace/workspace.service";
import { PostgresService } from "../src/data/postgres.service";
import { LlmService } from "../src/llm/llm.service";
import { ReportsService } from "../src/reports/reports.service";

const SCOPE: AgentActorScope = {
  tenantId: "tnt_alpha",
  userId: "usr_alice",
  canWriteReports: true,
};

describe("AgentService (Pi Kernel + System Tools + Private Scoping)", () => {
  it("retries from the selected user message after verifying conversation ownership and resets workspace transients", async () => {
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "chat-1" }] })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ id: "user-1", role: "user", content: "生成本周周报", message_order: "4" }],
        })
        .mockResolvedValueOnce({ rowCount: 5, rows: [] }),
    } as unknown as PostgresService;
    const workspace = {
      resetTransientFiles: jest.fn().mockResolvedValue(undefined),
    } as unknown as WorkspaceService;
    const service = new AgentService(
      db,
      {} as PiAgentRunner,
      workspace,
      {} as SystemToolsFactory,
      {} as ReportsService,
    );
    const target = service as unknown as {
      run: (
        scope: AgentActorScope,
        conversationId: string,
        content: string,
        emit?: unknown,
        signal?: AbortSignal,
      ) => Promise<{ id: string }>;
    };
    const run = jest.spyOn(target, "run").mockResolvedValue({ id: "chat-1" });

    await expect(service.retryMessage(SCOPE, "chat-1", "user-1")).resolves.toEqual({ id: "chat-1" });
    expect(db.query).toHaveBeenNthCalledWith(
      1,
      "SELECT id FROM agent_conversations WHERE id=$1 AND tenant_id=$2 AND user_id=$3",
      ["chat-1", SCOPE.tenantId, SCOPE.userId],
    );
    expect(db.query).toHaveBeenNthCalledWith(
      3,
      "DELETE FROM agent_messages WHERE conversation_id=$1 AND message_order>=$2",
      ["chat-1", "4"],
    );
    expect(workspace.resetTransientFiles).toHaveBeenCalledWith(SCOPE.tenantId, "chat-1");
    expect(run).toHaveBeenCalledWith(SCOPE, "chat-1", "生成本周周报", undefined, expect.any(AbortSignal));
  });

  it("blocks retrying another user's private conversation before deleting any messages (ADR-5)", async () => {
    const db = {
      query: jest.fn().mockResolvedValueOnce({ rowCount: 0, rows: [] }),
    } as unknown as PostgresService;
    const service = new AgentService(
      db,
      {} as PiAgentRunner,
      {} as WorkspaceService,
      {} as SystemToolsFactory,
      {} as ReportsService,
    );

    await expect(service.retryMessage(SCOPE, "chat-other", "user-1")).rejects.toBeInstanceOf(NotFoundException);
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("replaces a user message and reruns from the edited content", async () => {
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "chat-1" }] })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ id: "user-1", role: "user", content: "生成日报", message_order: "4" }],
        })
        .mockResolvedValueOnce({ rowCount: 4, rows: [] }),
    } as unknown as PostgresService;
    const workspace = {
      resetTransientFiles: jest.fn().mockResolvedValue(undefined),
    } as unknown as WorkspaceService;
    const service = new AgentService(
      db,
      {} as PiAgentRunner,
      workspace,
      {} as SystemToolsFactory,
      {} as ReportsService,
    );
    const target = service as unknown as {
      run: (
        scope: AgentActorScope,
        conversationId: string,
        content: string,
        emit?: unknown,
        signal?: AbortSignal,
      ) => Promise<{ id: string }>;
    };
    const run = jest.spyOn(target, "run").mockResolvedValue({ id: "chat-1" });

    await expect(service.editMessage(SCOPE, "chat-1", "user-1", "  生成最近七天周报  "))
      .resolves.toEqual({ id: "chat-1" });
    expect(db.query).toHaveBeenNthCalledWith(
      3,
      "DELETE FROM agent_messages WHERE conversation_id=$1 AND message_order>=$2",
      ["chat-1", "4"],
    );
    expect(workspace.resetTransientFiles).toHaveBeenCalledWith(SCOPE.tenantId, "chat-1");
    expect(run).toHaveBeenCalledWith(SCOPE, "chat-1", "生成最近七天周报", undefined, expect.any(AbortSignal));
  });

  it("runs Pi minimal loop with system tools (bash intel -> write -> bash intel create) and persists report trace", async () => {
    const tmpWorkspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wec-agent-e2e-"));
    const prevRoot = process.env.AGENT_WORKSPACE_ROOT;
    process.env.AGENT_WORKSPACE_ROOT = tmpWorkspaceRoot;

    try {
      const db = {
        query: jest.fn().mockImplementation(async (sql: string) => {
          if (sql.includes("FROM agent_messages")) {
            return { rowCount: 0, rows: [] };
          }
          if (sql.includes("FROM documents d")) {
            return {
              rowCount: 1,
              rows: [
                {
                  id: "doc-1",
                  title: "储能电芯价格回暖",
                  author: "产业组",
                  canonical_url: "https://mp.weixin.qq.com/s/energy1",
                  published_at: "2026-08-20T09:00:00.000Z",
                  source_id: "src-1",
                  source_name: "储能观察",
                  group_id: "grp-1",
                  group_name: "新能源",
                  summary: "储能电芯 Q3 排产环比提升 15%。",
                  content_excerpt: "储能电芯 Q3 排产环比提升 15%，龙头厂满产。",
                },
              ],
            };
          }
          return { rowCount: 1, rows: [] };
        }),
      } as unknown as PostgresService;

      const reports = {
        createAgentReport: jest.fn().mockResolvedValue({
          id: "rpt-100",
          title: "新能源市场日报",
          report_type: "daily",
          document_count: 1,
          source_count: 1,
        }),
      } as unknown as ReportsService;

      const llm = {
        chatStream: jest
          .fn()
          .mockImplementationOnce(async (_messages, tools, onContent, onReasoning) => {
            // Verify only minimal Pi system tools are exposed (not legacy 8 business tools)
            const toolNames = (tools ?? []).map((t: { function: { name: string } }) => t.function.name);
            expect(toolNames).toEqual(["read", "write", "edit", "bash", "grep", "ls"]);
            onReasoning?.("先检索新能源文章。");
            onContent("正在检索相关文章。");
            return {
              content: "正在检索相关文章。",
              reasoning: "先检索新能源文章。",
              model: "test-pi-model",
              toolCalls: [
                {
                  id: "call-1",
                  type: "function",
                  function: {
                    name: "bash",
                    arguments: JSON.stringify({ command: "intel articles search --keyword 储能 --limit 10" }),
                  },
                },
              ],
            };
          })
          .mockImplementationOnce(async (_messages, _tools, _onContent, onReasoning) => {
            onReasoning?.("将报告写入 reports/draft.md。");
            return {
              content: null,
              reasoning: "将报告写入 reports/draft.md。",
              model: "test-pi-model",
              toolCalls: [
                {
                  id: "call-2",
                  type: "function",
                  function: {
                    name: "write",
                    arguments: JSON.stringify({
                      path: "reports/draft.md",
                      content: "# 新能源市场日报\n\n## 核心摘要\n- 储能电芯 Q3 排产提升 15%（[储能电芯价格回暖](https://mp.weixin.qq.com/s/energy1)）",
                    }),
                  },
                },
              ],
            };
          })
          .mockImplementationOnce(async () => ({
            content: null,
            reasoning: "调用 intel 保存报告入库。",
            model: "test-pi-model",
            toolCalls: [
              {
                id: "call-3",
                type: "function",
                function: {
                  name: "bash",
                  arguments: JSON.stringify({
                    command: 'intel reports create --file reports/draft.md --title "新能源市场日报" --type daily --docs doc-1',
                  }),
                },
              },
            ],
          }))
          .mockImplementationOnce(async (_messages, _tools, onContent, onReasoning) => {
            onReasoning?.("报告已入库，向用户简洁汇报。");
            onContent("已为您生成并保存《新能源市场日报》，可在右侧预览与下载。");
            return {
              content: "已为您生成并保存《新能源市场日报》，可在右侧预览与下载。",
              reasoning: "报告已入库，向用户简洁汇报。",
              model: "test-pi-model",
              toolCalls: [],
            };
          }),
      } as unknown as LlmService;

      const runner = new PiAgentRunner(llm);
      const workspace = new WorkspaceService();
      const bridge = new IntelBridgeService(db, reports);
      const mockContainerSandbox = {
        execCommand: jest.fn(async (runContext: IntelBridgeRunContext, command: string, opts: { onUpdate?: (u: unknown) => void }) => {
          opts.onUpdate?.({ content: [{ type: "text", text: `running ${command}` }], details: { sandboxMode: "container" } });
          const tokens = command.match(/(?:[^\s"]+|"[^"]*")+/g)?.map((t) => t.replace(/^"|"$/g, "")) ?? [];
          if (tokens[0] === "intel") {
            const res = await bridge.runIntelArgv(runContext, tokens.slice(1));
            if ("help" in res) {
              return { stdout: res.output, stderr: "", exitCode: 0, runtime: "docker" as const };
            }
            return {
              stdout: res.output,
              stderr: "",
              exitCode: 0,
              runtime: "docker" as const,
              intelAction: res.action,
              intelSummary: res.summary,
            };
          }
          return { stdout: "", stderr: "", exitCode: 0, runtime: "docker" as const };
        }),
      } as unknown as ContainerSandboxService;
      const toolsFactory = new SystemToolsFactory(mockContainerSandbox);
      const service = new AgentService(db, runner, workspace, toolsFactory, reports, mockContainerSandbox);

      jest
        .spyOn(service, "getConversation")
        .mockResolvedValueOnce({ id: "chat-1", messages: [], active_report: null } as never)
        .mockResolvedValueOnce({ id: "chat-1", messages: [], active_report: { id: "rpt-100" } } as never);

      const insertSpy = jest
        .spyOn(service as unknown as { insertMessage: (...args: unknown[]) => Promise<void> }, "insertMessage")
        .mockResolvedValue(undefined);

      const streamedEvents: AgentProgressEvent[] = [];
      const result = await service.sendMessage(SCOPE, "chat-1", "生成今天的新能源储能日报", (event) => {
        streamedEvents.push(event);
      });

      expect(result).toEqual({ id: "chat-1", messages: [], active_report: { id: "rpt-100" } });
      expect(reports.createAgentReport).toHaveBeenCalledWith(
        SCOPE.tenantId,
        expect.objectContaining({
          title: "新能源市场日报",
          reportType: "daily",
          documentIds: ["doc-1"],
          createdByUserId: SCOPE.userId,
        }),
      );

      // Verify streaming events include friendly labels & live tool_update
      expect(streamedEvents.some((e) => e.type === "tool_start" && e.label === "检索文章")).toBe(true);
      expect(streamedEvents.some((e) => e.type === "tool_update" && e.name === "bash")).toBe(true);
      expect(streamedEvents.some((e) => e.type === "tool_result" && e.label === "保存报告" && e.ok)).toBe(true);

      // Final persisted assistant message carries active report_id, runtime="pi", and full process trace
      const finalInsertCall = insertSpy.mock.calls.at(-1)!;
      expect(finalInsertCall[1]).toBe("assistant");
      expect(finalInsertCall[2]).toContain("新能源市场日报");
      expect(finalInsertCall[3]).toEqual(
        expect.objectContaining({
          report_id: "rpt-100",
          report_title: "新能源市场日报",
          runtime: "pi",
          model: "test-pi-model",
          process: expect.objectContaining({
            tools: expect.arrayContaining([
              expect.objectContaining({ name: "bash", label: "检索文章", ok: true, summary: "找到 1 篇文章" }),
              expect.objectContaining({ name: "write", label: "写入文件", ok: true }),
              expect.objectContaining({ name: "bash", label: "保存报告", ok: true, summary: "已保存《新能源市场日报》" }),
            ]),
          }),
        }),
      );
    } finally {
      if (prevRoot === undefined) delete process.env.AGENT_WORKSPACE_ROOT;
      else process.env.AGENT_WORKSPACE_ROOT = prevRoot;
      await fs.rm(tmpWorkspaceRoot, { recursive: true, force: true });
    }
  });
});
