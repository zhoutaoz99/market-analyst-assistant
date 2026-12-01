import { HttpException } from "@nestjs/common";
import { LlmChatMessage, LlmService, LlmToolCall, LlmToolDefinition } from "../../llm/llm.service";
import type {
  AssistantMessage,
  JsonObject,
  Model,
  PiRuntime,
  SimpleStreamOptions,
  StreamFn,
  TextContent,
  ThinkingContent,
  Tool,
  ToolCall,
  TranscriptContext,
  Usage,
} from "./pi-loader";

const EMPTY_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export interface LlmStreamAdapterOptions {
  /** Prefer streaming LLM calls when available (true for SSE/NDJSON requests). */
  preferStreaming: boolean;
}

/**
 * Bridges existing NestJS `LlmService` (dynamic encrypted DB settings + OpenAI-compatible
 * gateways + `reasoning_content` + non-SSE fallback) into `@earendil-works/pi-agent-core`'s
 * `StreamFn` contract.
 */
export function createLlmStreamFn(
  llm: LlmService,
  runtime: PiRuntime,
  adapterOptions: LlmStreamAdapterOptions,
): StreamFn {
  return (model, transcriptContext, options) => {
    const stream = runtime.createAssistantMessageEventStream();
    void pumpLlmCompletion(llm, runtime, model, transcriptContext, options, adapterOptions, stream);
    return stream;
  };
}

export function buildPlaceholderModel(modelId = "configured-llm"): Model<"openai-completions"> {
  return {
    id: modelId,
    name: modelId,
    api: "openai-completions",
    provider: "openai-compatible",
    baseUrl: "",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
  };
}

async function pumpLlmCompletion(
  llm: LlmService,
  runtime: PiRuntime,
  model: Model<string>,
  transcriptContext: TranscriptContext,
  options: SimpleStreamOptions | undefined,
  adapterOptions: LlmStreamAdapterOptions,
  stream: ReturnType<PiRuntime["createAssistantMessageEventStream"]>,
) {
  const startedAt = Date.now();
  const content: Array<TextContent | ThinkingContent | ToolCall> = [];
  const partial: AssistantMessage = {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { ...EMPTY_USAGE, cost: { ...EMPTY_USAGE.cost } },
    stopReason: "pending",
    timestamp: startedAt,
  };

  let thinkingIndex = -1;
  let textIndex = -1;

  const snapshot = (): AssistantMessage => ({
    ...partial,
    content: content.map((block) => ({ ...block })),
  });

  const closeOpenBlocks = () => {
    if (thinkingIndex >= 0) {
      const block = content[thinkingIndex] as ThinkingContent;
      stream.push({
        type: "thinking_end",
        contentIndex: thinkingIndex,
        content: block.thinking,
        partial: snapshot(),
      });
      thinkingIndex = -1;
    }
    if (textIndex >= 0) {
      const block = content[textIndex] as TextContent;
      stream.push({
        type: "text_end",
        contentIndex: textIndex,
        content: block.text,
        partial: snapshot(),
      });
      textIndex = -1;
    }
  };

  const pushThinkingDelta = (delta: string) => {
    if (!delta) return;
    if (thinkingIndex < 0) {
      thinkingIndex = content.length;
      content.push({ type: "thinking", thinking: "" });
      stream.push({ type: "thinking_start", contentIndex: thinkingIndex, partial: snapshot() });
    }
    const block = content[thinkingIndex] as ThinkingContent;
    block.thinking += delta;
    stream.push({
      type: "thinking_delta",
      contentIndex: thinkingIndex,
      delta,
      partial: snapshot(),
    });
  };

  const pushTextDelta = (delta: string) => {
    if (!delta) return;
    if (textIndex < 0) {
      textIndex = content.length;
      content.push({ type: "text", text: "" });
      stream.push({ type: "text_start", contentIndex: textIndex, partial: snapshot() });
    }
    const block = content[textIndex] as TextContent;
    block.text += delta;
    stream.push({
      type: "text_delta",
      contentIndex: textIndex,
      delta,
      partial: snapshot(),
    });
  };

  try {
    const signal = options?.signal;
    if (signal?.aborted) {
      throw createAbortError();
    }

    const { messages, tools } = convertTranscriptToLlmPayload(runtime, transcriptContext);
    stream.push({ type: "start", partial: snapshot() });

    const canStream = adapterOptions.preferStreaming && typeof llm.chatStream === "function";
    const completion = canStream
      ? await llm.chatStream(messages, tools, pushTextDelta, pushThinkingDelta, signal)
      : await llm.chat(messages, tools, signal);

    if (!canStream) {
      if (completion.reasoning) pushThinkingDelta(completion.reasoning);
      if (completion.content) pushTextDelta(completion.content);
    }

    closeOpenBlocks();

    const parsedToolCalls = (completion.toolCalls ?? []).map((call) => toPiToolCall(call));
    for (const toolCall of parsedToolCalls) {
      const index = content.length;
      content.push(toolCall);
      stream.push({ type: "toolcall_start", contentIndex: index, partial: snapshot() });
      stream.push({ type: "toolcall_end", contentIndex: index, toolCall, partial: snapshot() });
    }

    partial.model = completion.model || model.id;
    const stopReason = parsedToolCalls.length > 0 ? "toolUse" : "stop";
    partial.stopReason = stopReason;

    stream.push({ type: "done", reason: stopReason, message: snapshot() });
    stream.end();
  } catch (error) {
    closeOpenBlocks();
    const aborted = Boolean(options?.signal?.aborted || isAbortError(error));
    const reason = aborted ? "aborted" : "error";
    partial.stopReason = reason;
    partial.errorMessage = aborted ? "已停止生成" : extractErrorMessage(error);
    stream.push({ type: "error", reason, error: snapshot() });
    stream.end();
  }
}

export function convertTranscriptToLlmPayload(
  runtime: PiRuntime,
  transcriptContext: TranscriptContext,
): { messages: LlmChatMessage[]; tools: LlmToolDefinition[] } {
  const systemPrompt = runtime.getCurrentSystemPrompt(transcriptContext.messages).trim();
  const declaredTools = runtime.getCurrentTools(transcriptContext.messages);
  const tools = declaredTools.map(toLlmToolDefinition);

  const messages: LlmChatMessage[] = [];
  if (systemPrompt) {
    messages.push({ role: "system", content: systemPrompt });
  }

  for (const msg of transcriptContext.messages) {
    if (msg.role === "system") continue;
    if (msg.role === "user") {
      const content =
        typeof msg.content === "string"
          ? msg.content
          : msg.content
              .map((part) => (part.type === "text" ? part.text : ""))
              .filter(Boolean)
              .join("\n");
      messages.push({ role: "user", content });
      continue;
    }
    if (msg.role === "assistant") {
      if (msg.stopReason === "error" || msg.stopReason === "aborted") {
        continue;
      }
      const textParts: string[] = [];
      const thinkingParts: string[] = [];
      const toolCalls: LlmToolCall[] = [];

      for (const block of msg.content) {
        if (block.type === "text" && block.text) textParts.push(block.text);
        if (block.type === "thinking" && block.thinking) thinkingParts.push(block.thinking);
        if (block.type === "toolCall") {
          toolCalls.push({
            id: block.id,
            type: "function",
            function: {
              name: block.name,
              arguments: JSON.stringify(block.arguments ?? {}),
            },
          });
        }
      }

      const contentText = textParts.join("\n").trim();
      const reasoning = thinkingParts.join("\n").trim();
      const chatMessage: LlmChatMessage = {
        role: "assistant",
        content: contentText || (toolCalls.length ? null : ""),
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      };
      messages.push(chatMessage);
      continue;
    }
    if (msg.role === "toolResult") {
      const contentText = msg.content
        .map((part) => (part.type === "text" ? part.text : "[image]"))
        .join("\n");
      messages.push({
        role: "tool",
        tool_call_id: msg.toolCallId,
        name: msg.toolName,
        content: contentText,
      });
    }
  }

  return { messages, tools };
}

function toLlmToolDefinition(tool: Tool): LlmToolDefinition {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: JSON.parse(JSON.stringify(tool.parameters)) as Record<string, unknown>,
    },
  };
}

function toPiToolCall(call: LlmToolCall): ToolCall {
  const rawArgs = call.function.arguments || "{}";
  try {
    const parsed = JSON.parse(rawArgs) as unknown;
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
      return {
        type: "toolCall",
        id: call.id,
        name: call.function.name,
        arguments: {},
        argumentsError: `工具参数必须是 JSON 对象，实际收到：${rawArgs.slice(0, 200)}`,
      };
    }
    return {
      type: "toolCall",
      id: call.id,
      name: call.function.name,
      arguments: parsed as JsonObject,
    };
  } catch (error) {
    return {
      type: "toolCall",
      id: call.id,
      name: call.function.name,
      arguments: {},
      argumentsError: `工具参数不是有效的 JSON 对象（${error instanceof Error ? error.message : String(error)}）`,
    };
  }
}

function createAbortError(): Error {
  const error = new Error("已停止生成");
  error.name = "AbortError";
  return error;
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError";
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body === "string") return body;
    if (body && typeof body === "object" && "message" in body) {
      const msg = (body as { message?: string | string[] }).message;
      return Array.isArray(msg) ? msg.join("；") : msg || error.message;
    }
  }
  return error instanceof Error ? error.message : String(error);
}
