import { BadGatewayException, BadRequestException, Injectable } from "@nestjs/common";
import { SettingsService } from "../settings/settings.service";
import { buildReportSummaryPrompts } from "./prompts/report-summary.prompts";

export interface LlmToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface LlmChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  reasoning_content?: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: LlmToolCall[];
}

export interface LlmToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

interface ChatCompletionBody {
  choices?: Array<{
    message?: {
      content?: string | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
      tool_calls?: LlmToolCall[];
    };
    delta?: {
      content?: string | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
      tool_calls?: Array<{
        index: number;
        id?: string;
        type?: "function";
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
}

@Injectable()
export class LlmService {
  constructor(private readonly settings: SettingsService) {}

  async complete(systemPrompt: string, userPrompt: string) {
    const result = await this.chat([
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ]);
    if (!result.content) throw new BadGatewayException("LLM 未返回有效的总结内容");
    return { content: result.content, model: result.model };
  }

  async generateReportSummary(input: {
    title: string;
    contentMarkdown: string;
    reportType?: string;
  }): Promise<string> {
    if (!input.contentMarkdown.trim()) return "";
    const { systemPrompt, userPrompt } = buildReportSummaryPrompts(input);
    const result = await this.complete(systemPrompt, userPrompt);
    return normalizeAiReportSummary(result.content);
  }

  async chat(messages: LlmChatMessage[], tools?: LlmToolDefinition[], signal?: AbortSignal) {
    const config = await this.settings.get("llm");
    if (!config.apiKey) throw new BadRequestException("请先在控制台配置 LLM API Key");
    let response: Response;
    try {
      response = await fetch(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          model: config.model,
          temperature: config.temperature,
          messages,
          ...(tools?.length ? { tools, tool_choice: "auto" } : {}),
        }),
        signal: buildRequestSignal(120000, signal),
      });
    } catch (error) {
      if (signal?.aborted) throw createAbortError();
      throw new BadGatewayException(`LLM 连接失败：${error instanceof Error ? error.message : String(error)}`);
    }
    const text = await response.text();
    if (!response.ok) throw new BadGatewayException(`LLM HTTP ${response.status}: ${text.slice(0, 500)}`);
    try {
      const body = JSON.parse(text) as ChatCompletionBody;
      const message = body.choices?.[0]?.message;
      const content = message?.content?.trim() || null;
      const reasoning = explicitReasoning(message)?.trim() || null;
      const toolCalls = message?.tool_calls ?? [];
      if (!content && !toolCalls.length) throw new Error("empty completion");
      return { content, reasoning, toolCalls, model: config.model };
    } catch {
      throw new BadGatewayException("LLM 未返回有效的总结内容");
    }
  }

  async chatStream(
    messages: LlmChatMessage[],
    tools: LlmToolDefinition[] | undefined,
    onContent: (delta: string) => void,
    onReasoning?: (delta: string) => void,
    signal?: AbortSignal,
  ) {
    const config = await this.settings.get("llm");
    if (!config.apiKey) throw new BadRequestException("请先在控制台配置 LLM API Key");
    if (signal?.aborted) throw createAbortError();
    let response: Response;
    try {
      response = await fetch(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          model: config.model,
          temperature: config.temperature,
          messages,
          stream: true,
          ...(tools?.length ? { tools, tool_choice: "auto" } : {}),
        }),
        signal: buildRequestSignal(120000, signal),
      });
    } catch (error) {
      if (signal?.aborted) throw createAbortError();
      throw new BadGatewayException(`LLM 连接失败：${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      const errorText = await response.text();
      throw new BadGatewayException(`LLM HTTP ${response.status}: ${errorText.slice(0, 500)}`);
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!response.body || !contentType.includes("text/event-stream")) {
      const text = await response.text();
      try {
        const body = JSON.parse(text) as ChatCompletionBody;
        const message = body.choices?.[0]?.message;
        const content = message?.content?.trim() || null;
        const reasoning = explicitReasoning(message)?.trim() || null;
        if (content) onContent(content);
        if (reasoning) onReasoning?.(reasoning);
        const toolCalls = message?.tool_calls ?? [];
        if (!content && !toolCalls.length) throw new Error("empty completion");
        return { content, reasoning, toolCalls, model: config.model };
      } catch {
        throw new BadGatewayException("LLM 未返回有效的流式内容");
      }
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const calls = new Map<number, LlmToolCall>();
    let buffer = "";
    let content = "";
    let reasoning = "";

    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const consumeLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") return;
      let chunk: ChatCompletionBody;
      try { chunk = JSON.parse(data) as ChatCompletionBody; } catch { return; }
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) {
        content += delta.content;
        onContent(delta.content);
      }
      const reasoningDelta = explicitReasoning(delta);
      if (reasoningDelta) {
        reasoning += reasoningDelta;
        onReasoning?.(reasoningDelta);
      }
      for (const part of delta?.tool_calls ?? []) {
        const current = calls.get(part.index) ?? {
          id: part.id ?? `tool_call_${part.index}`,
          type: "function" as const,
          function: { name: "", arguments: "" },
        };
        if (part.id) current.id = part.id;
        if (part.function?.name) current.function.name += part.function.name;
        if (part.function?.arguments) current.function.arguments += part.function.arguments;
        calls.set(part.index, current);
      }
    };

    try {
      while (true) {
        if (signal?.aborted) throw createAbortError();
        const { done, value } = await reader.read();
        if (signal?.aborted) throw createAbortError();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) consumeLine(line);
        if (done) break;
      }
      if (buffer) consumeLine(buffer);
    } catch (error) {
      if (signal?.aborted) throw createAbortError();
      throw error;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }

    const toolCalls = [...calls.entries()].sort(([left], [right]) => left - right).map(([, call]) => call);
    const finalContent = content.trim() || null;
    if (!finalContent && !toolCalls.length) throw new BadGatewayException("LLM 未返回有效的流式内容");
    return { content: finalContent, reasoning: reasoning.trim() || null, toolCalls, model: config.model };
  }

  async test() {
    const result = await this.complete("你是连通性测试助手，只返回一句简短中文。", "请回复：市场分析助手连接成功。");
    return { status: "ok", message: result.content, model: result.model };
  }
}

function explicitReasoning(value: { reasoning?: string | null; reasoning_content?: string | null } | undefined) {
  return value?.reasoning_content || value?.reasoning || null;
}

function buildRequestSignal(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return external ? AbortSignal.any([timeoutSignal, external]) : timeoutSignal;
}

function createAbortError(): Error {
  const error = new Error("已停止生成");
  error.name = "AbortError";
  return error;
}

export function normalizeAiReportSummary(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:markdown|md)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
}
