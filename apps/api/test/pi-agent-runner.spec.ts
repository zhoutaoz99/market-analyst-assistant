import { compactAgentContext } from "../src/agent/kernel/context-compactor";
import { DEFAULT_AGENT_RUN_TIMEOUT_MS, PiAgentRunner } from "../src/agent/kernel/pi-agent-runner";
import type { AgentEvent, AgentMessage, AgentTool } from "../src/agent/kernel/pi-loader";
import { LlmService } from "../src/llm/llm.service";

describe("PiAgentRunner (powered by @earendil-works/pi-agent-core)", () => {
  it("runs a multi-turn loop with streaming deltas, tool validation, onUpdate, and tool results", async () => {
    const llm = {
      chatStream: jest
        .fn()
        .mockImplementationOnce(async (_messages, _tools, onContent, onReasoning) => {
          onReasoning?.("先查看工作区文件。");
          onContent("我将读取文件。");
          return {
            content: "我将读取文件。",
            reasoning: "先查看工作区文件。",
            model: "deepseek-reasoner",
            toolCalls: [
              {
                id: "call-1",
                type: "function",
                function: { name: "echo_tool", arguments: JSON.stringify({ text: "hello" }) },
              },
            ],
          };
        })
        .mockImplementationOnce(async (messages, _tools, onContent, onReasoning) => {
          expect(messages.some((m: { role: string; content: string }) => m.role === "tool" && m.content.includes("ECHO:hello"))).toBe(true);
          onReasoning?.("综合结果给出结论。");
          onContent("最终结论：hello");
          return {
            content: "最终结论：hello",
            reasoning: "综合结果给出结论。",
            model: "deepseek-reasoner",
            toolCalls: [],
          };
        }),
    } as unknown as LlmService;

    const echoTool: AgentTool = {
      name: "echo_tool",
      label: "回显测试",
      description: "Echo input text",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string" },
        },
        required: ["text"],
        additionalProperties: false,
      },
      execute: async (_id, params, _signal, onUpdate) => {
        const input = params as { text: string };
        onUpdate?.({
          content: [{ type: "text", text: "processing..." }],
          details: { stage: "running" },
        });
        return {
          content: [{ type: "text", text: `ECHO:${input.text}` }],
          details: { echoed: input.text },
        };
      },
    };

    const events: AgentEvent[] = [];
    const runner = new PiAgentRunner(llm);
    const result = await runner.run({
      systemPrompt: "你是测试助手。",
      history: [],
      userPrompt: "请回显 hello",
      tools: [echoTool],
      preferStreaming: true,
      onEvent: (event) => {
        events.push(event);
      },
    });

    expect(result.aborted).toBe(false);
    expect(result.timedOut).toBe(false);
    expect(result.errorMessage).toBeUndefined();
    expect(result.turns).toBe(2);
    expect(result.model).toBe("deepseek-reasoner");
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining([
        "agent_start",
        "turn_start",
        "message_update",
        "tool_execution_start",
        "tool_execution_update",
        "tool_execution_end",
        "turn_end",
        "agent_end",
      ]),
    );
    const finalText = result.finalAssistantMessage?.content
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text)
      .join("");
    expect(finalText).toBe("最终结论：hello");
  });

  it("allows unbounded tool turns by default and defaults run timeout to 1 hour", async () => {
    expect(DEFAULT_AGENT_RUN_TIMEOUT_MS).toBe(3_600_000);
    let callCount = 0;
    const llm = {
      chat: jest.fn().mockImplementation(async () => {
        callCount += 1;
        if (callCount <= 20) {
          return {
            content: null,
            reasoning: null,
            model: "test-model",
            toolCalls: [
              {
                id: `call-${callCount}`,
                type: "function",
                function: { name: "noop", arguments: "{}" },
              },
            ],
          };
        }
        return {
          content: "20 步全部完成",
          reasoning: null,
          model: "test-model",
          toolCalls: [],
        };
      }),
    } as unknown as LlmService;

    const noopTool: AgentTool = {
      name: "noop",
      label: "空操作",
      description: "No-op tool",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
    };

    const runner = new PiAgentRunner(llm);
    const result = await runner.run({
      systemPrompt: "test",
      history: [],
      userPrompt: "run 20 steps",
      tools: [noopTool],
      preferStreaming: false,
    });

    expect(result.turns).toBe(21);
    expect(result.timedOut).toBe(false);
    expect(result.aborted).toBe(false);
    expect(llm.chat).toHaveBeenCalledTimes(21);
  });

  it("stops cleanly with timedOut=true when total run timeoutMs expires", async () => {
    const llm = {
      chatStream: jest.fn().mockImplementation(async (_messages, _tools, _onContent, _onReasoning, signal?: AbortSignal) => {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            const err = new Error("timeout abort");
            err.name = "AbortError";
            reject(err);
          });
        });
      }),
    } as unknown as LlmService;

    const runner = new PiAgentRunner(llm);
    const result = await runner.run({
      systemPrompt: "test",
      history: [],
      userPrompt: "slow task",
      tools: [],
      preferStreaming: true,
      timeoutMs: 120,
    });

    expect(result.timedOut).toBe(true);
    expect(result.aborted).toBe(false);
  });

  it("propagates AbortSignal and exits cleanly with aborted=true", async () => {
    const controller = new AbortController();
    const llm = {
      chatStream: jest.fn().mockImplementation(async (_messages, _tools, _onContent, _onReasoning, signal?: AbortSignal) => {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            const err = new Error("已停止生成");
            err.name = "AbortError";
            reject(err);
          });
          controller.abort();
        });
      }),
    } as unknown as LlmService;

    const runner = new PiAgentRunner(llm);
    const result = await runner.run({
      systemPrompt: "test",
      history: [],
      userPrompt: "cancel me",
      tools: [],
      preferStreaming: true,
      signal: controller.signal,
    });

    expect(result.aborted).toBe(true);
    expect(result.finalAssistantMessage?.stopReason).toBe("aborted");
  });

  it("compacts old oversized tool outputs while preserving system messages and tool call pairs", () => {
    const bigPayload = "A".repeat(5000);
    const messages: AgentMessage[] = [
      { role: "system", content: "SYSTEM", timestamp: 0 },
      { role: "user", content: "第一轮问题", timestamp: 1 },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "a.md" } }],
        api: "openai-completions",
        provider: "openai-compatible",
        model: "m",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "toolUse",
        timestamp: 2,
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "read",
        content: [{ type: "text", text: bigPayload }],
        isError: false,
        timestamp: 3,
      },
      { role: "user", content: "最新问题", timestamp: 4 },
    ];

    const compacted = compactAgentContext(messages, {
      recentProtectedMessages: 1,
      maxOldToolResultChars: 1000,
      maxTotalChars: 20_000,
    });

    expect(compacted[0].role).toBe("system");
    const foldedTool = compacted.find((m) => m.role === "toolResult");
    expect(foldedTool && foldedTool.role === "toolResult").toBe(true);
    if (foldedTool && foldedTool.role === "toolResult") {
      const text = foldedTool.content[0].type === "text" ? foldedTool.content[0].text : "";
      expect(text.length).toBeLessThan(2000);
      expect(text).toContain("上下文已折叠");
    }
  });
});
