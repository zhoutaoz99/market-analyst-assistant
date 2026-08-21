import { AgentService } from "../src/agent/agent.service";
import { AgentToolsService } from "../src/agent/agent-tools.service";
import { PostgresService } from "../src/data/postgres.service";
import { LlmService } from "../src/llm/llm.service";
import { ReportsService } from "../src/reports/reports.service";

describe("AgentService message retry", () => {
  it("retries from the selected user message content", async () => {
    const db = {
      query: jest.fn()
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
      run: (conversationId: string, content: string) => Promise<{ id: string }>;
    };
    const run = jest.spyOn(target, "run").mockResolvedValue({ id: "chat-1" });

    await expect(service.retryMessage("chat-1", "user-1")).resolves.toEqual({ id: "chat-1" });
    expect(db.query).toHaveBeenNthCalledWith(
      2,
      "DELETE FROM agent_messages WHERE conversation_id=$1 AND message_order>=$2",
      ["chat-1", "4"],
    );
    expect(run).toHaveBeenCalledWith("chat-1", "生成本周周报", undefined);
  });

  it("replaces a user message and reruns from the edited content", async () => {
    const db = {
      query: jest.fn()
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
      run: (conversationId: string, content: string) => Promise<{ id: string }>;
    };
    const run = jest.spyOn(target, "run").mockResolvedValue({ id: "chat-1" });

    await expect(service.editMessage("chat-1", "user-1", "  生成最近七天周报  "))
      .resolves.toEqual({ id: "chat-1" });
    expect(db.query).toHaveBeenNthCalledWith(
      2,
      "DELETE FROM agent_messages WHERE conversation_id=$1 AND message_order>=$2",
      ["chat-1", "4"],
    );
    expect(run).toHaveBeenCalledWith("chat-1", "生成最近七天周报", undefined);
  });
});
