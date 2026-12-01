import { NotFoundException } from "@nestjs/common";
import { AgentActorScope, AgentService } from "../src/agent/agent.service";
import { AgentToolsService } from "../src/agent/agent-tools.service";
import { PostgresService } from "../src/data/postgres.service";
import { LlmService } from "../src/llm/llm.service";
import { ReportsService } from "../src/reports/reports.service";

const SCOPE: AgentActorScope = {
  tenantId: "tnt_alpha",
  userId: "usr_alice",
  canWriteReports: true,
};

describe("AgentService message retry & private scoping", () => {
  it("retries from the selected user message after verifying conversation ownership", async () => {
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "chat-1" }] })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ id: "user-1", role: "user", content: "生成本周周报", message_order: "4" }],
        })
        .mockResolvedValueOnce({ rowCount: 5, rows: [] }),
    } as unknown as PostgresService;
    const service = new AgentService(
      db,
      {} as LlmService,
      {} as AgentToolsService,
      {} as ReportsService,
    );
    const target = service as unknown as {
      run: (scope: AgentActorScope, conversationId: string, content: string) => Promise<{ id: string }>;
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
    expect(run).toHaveBeenCalledWith(SCOPE, "chat-1", "生成本周周报", undefined);
  });

  it("blocks retrying another user's private conversation before deleting any messages (ADR-5)", async () => {
    const db = {
      query: jest.fn().mockResolvedValueOnce({ rowCount: 0, rows: [] }),
    } as unknown as PostgresService;
    const service = new AgentService(
      db,
      {} as LlmService,
      {} as AgentToolsService,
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
    const service = new AgentService(
      db,
      {} as LlmService,
      {} as AgentToolsService,
      {} as ReportsService,
    );
    const target = service as unknown as {
      run: (scope: AgentActorScope, conversationId: string, content: string) => Promise<{ id: string }>;
    };
    const run = jest.spyOn(target, "run").mockResolvedValue({ id: "chat-1" });

    await expect(service.editMessage(SCOPE, "chat-1", "user-1", "  生成最近七天周报  "))
      .resolves.toEqual({ id: "chat-1" });
    expect(db.query).toHaveBeenNthCalledWith(
      3,
      "DELETE FROM agent_messages WHERE conversation_id=$1 AND message_order>=$2",
      ["chat-1", "4"],
    );
    expect(run).toHaveBeenCalledWith(SCOPE, "chat-1", "生成最近七天周报", undefined);
  });

  it("persists the reasoning and tool trace and passes tenant scope to tools", async () => {
    const toolCall = {
      id: "call-1",
      type: "function" as const,
      function: { name: "list_sources", arguments: "{\"name\":\"新能源\"}" },
    };
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rowCount: 1, rows: [] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] }),
    } as unknown as PostgresService;
    const llm = {
      chat: jest.fn()
        .mockResolvedValueOnce({
          content: "我先查询公众号。",
          reasoning: "先确认公众号范围。",
          toolCalls: [toolCall],
          model: "test-model",
        })
        .mockResolvedValueOnce({
          content: "最终答案",
          reasoning: "综合工具结果。",
          toolCalls: [],
          model: "test-model",
        }),
    } as unknown as LlmService;
    const tools = {
      definitions: [],
      execute: jest.fn().mockResolvedValue({ sources: [{ id: "source-1" }] }),
    } as unknown as AgentToolsService;
    const service = new AgentService(db, llm, tools, {} as ReportsService);
    jest.spyOn(service, "getConversation")
      .mockResolvedValueOnce({ messages: [] } as never)
      .mockResolvedValueOnce({ id: "chat-1", messages: [] } as never);
    const target = service as unknown as {
      run: (scope: AgentActorScope, conversationId: string, content: string) => Promise<{ id: string }>;
      insertMessage: (...args: unknown[]) => Promise<void>;
      toLlmMessage: (message: unknown) => unknown;
    };
    const insertMessage = jest.spyOn(target, "insertMessage").mockResolvedValue(undefined);

    await expect(target.run(SCOPE, "chat-1", "分析新能源公众号")).resolves.toEqual({ id: "chat-1", messages: [] });

    expect(tools.execute).toHaveBeenCalledWith(
      "list_sources",
      { name: "新能源" },
      "test-model",
      { tenantId: SCOPE.tenantId, userId: SCOPE.userId, canWriteReports: true },
    );
    const finalMetadata = insertMessage.mock.calls[3][3];
    expect(finalMetadata).toEqual(expect.objectContaining({
      reasoning_content: "综合工具结果。",
      process: {
        statuses: ["正在读取对话上下文", "正在理解需求并规划检索步骤", "正在结合工具结果继续分析"],
        thoughts: [
          { turn: 0, content: "先确认公众号范围。\n\n我先查询公众号。" },
          { turn: 1, content: "综合工具结果。" },
        ],
        tools: [expect.objectContaining({
          callId: "call-1",
          name: "list_sources",
          ok: true,
          input: { name: "新能源" },
          summary: "找到 1 个公众号",
        })],
      },
    }));
  });
});
