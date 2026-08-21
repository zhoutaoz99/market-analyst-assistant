import { LlmService } from "../src/llm/llm.service";
import { SettingsService } from "../src/settings/settings.service";

describe("LlmService streaming chat", () => {
  afterEach(() => jest.restoreAllMocks());

  it("streams visible content and assembles incremental tool calls", async () => {
    const chunks = [
      `data: {"choices":[{"delta":{"content":"正在分析"}}]}\n\n`,
      `data: {"choices":[{"delta":{"reasoning_content":"internal reasoning","tool_calls":[{"index":0,"id":"call-1","type":"function","function":{"name":"search_articles","arguments":"{\\"limit\\":"}}]}}]}\n\n`,
      `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"20}"}}]}}]}\n\n`,
      "data: [DONE]\n\n",
    ];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }));
    const settings = {
      get: jest.fn().mockResolvedValue({
        baseUrl: "https://llm.example/v1",
        apiKey: "test-key",
        model: "test-model",
        temperature: 0.2,
      }),
    } as unknown as SettingsService;
    const service = new LlmService(settings);
    const deltas: string[] = [];
    const reasoningDeltas: string[] = [];

    const result = await service.chatStream(
      [{ role: "user", content: "生成周报" }],
      [],
      (delta) => deltas.push(delta),
      (delta) => reasoningDeltas.push(delta),
    );

    expect(deltas).toEqual(["正在分析"]);
    expect(reasoningDeltas).toEqual(["internal reasoning"]);
    expect(result).toEqual({
      content: "正在分析",
      reasoning: "internal reasoning",
      model: "test-model",
      toolCalls: [{
        id: "call-1",
        type: "function",
        function: { name: "search_articles", arguments: "{\"limit\":20}" },
      }],
    });
    expect(fetch).toHaveBeenCalledWith(
      "https://llm.example/v1/chat/completions",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
