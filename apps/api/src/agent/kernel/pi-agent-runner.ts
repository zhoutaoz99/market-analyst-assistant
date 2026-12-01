import { Injectable } from "@nestjs/common";
import { LlmService } from "../../llm/llm.service";
import { compactAgentContext, ContextCompactionOptions, defaultConvertToLlm } from "./context-compactor";
import { buildPlaceholderModel, createLlmStreamFn } from "./pi-llm-stream-adapter";
import {
  type AfterToolCallContext,
  type AfterToolCallResult,
  type AgentContext,
  type AgentEvent,
  type AgentLoopConfig,
  type AgentMessage,
  type AgentTool,
  type AssistantMessage,
  type BeforeToolCallContext,
  type BeforeToolCallResult,
  loadPiRuntime,
} from "./pi-loader";

export interface PiAgentRunOptions {
  systemPrompt: string;
  history: AgentMessage[];
  userPrompt: string;
  tools: AgentTool<any>[];
  preferStreaming: boolean;
  /** Maximum total wall-clock runtime in milliseconds (default: 1 hour / 3,600,000 ms). */
  timeoutMs?: number;
  compaction?: ContextCompactionOptions;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  beforeToolCall?: (
    context: BeforeToolCallContext,
    signal?: AbortSignal,
  ) => Promise<BeforeToolCallResult | undefined>;
  afterToolCall?: (
    context: AfterToolCallContext,
    signal?: AbortSignal,
  ) => Promise<AfterToolCallResult | undefined>;
  getSteeringMessages?: () => Promise<AgentMessage[]>;
  getFollowUpMessages?: () => Promise<AgentMessage[]>;
}

export interface PiAgentRunResult {
  newMessages: AgentMessage[];
  finalAssistantMessage: AssistantMessage | null;
  model: string;
  turns: number;
  timedOut: boolean;
  aborted: boolean;
  errorMessage?: string;
}

export const DEFAULT_AGENT_RUN_TIMEOUT_MS = Math.max(
  Number(process.env.AGENT_RUN_TIMEOUT_MS ?? 3_600_000),
  1_000,
);

/**
 * Minimal execution kernel powered directly by `@earendil-works/pi-agent-core`'s
 * `runAgentLoop`. No hard turn/step cap — bounded by total run timeout (default 1 hour)
 * and caller AbortSignal.
 */
@Injectable()
export class PiAgentRunner {
  constructor(private readonly llm: LlmService) {}

  async run(options: PiAgentRunOptions): Promise<PiAgentRunResult> {
    const runtime = await loadPiRuntime();
    const timeoutMs = Math.max(options.timeoutMs ?? DEFAULT_AGENT_RUN_TIMEOUT_MS, 100);
    const model = buildPlaceholderModel();
    const streamFn = createLlmStreamFn(this.llm, runtime, {
      preferStreaming: options.preferStreaming,
    });

    const timeoutController = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort();
    }, timeoutMs);
    timer.unref?.();

    const combinedSignal = options.signal
      ? AbortSignal.any([options.signal, timeoutController.signal])
      : timeoutController.signal;

    const context: AgentContext = {
      messages: [
        {
          role: "system",
          content: options.systemPrompt,
          timestamp: Date.now(),
        },
        ...options.history,
      ],
      tools: options.tools,
    };

    const prompts: AgentMessage[] = [
      {
        role: "user",
        content: options.userPrompt,
        timestamp: Date.now(),
      },
    ];

    let turns = 0;
    let lastAssistant: AssistantMessage | null = null;
    let lastModel = "";

    const config: AgentLoopConfig = {
      model,
      toolExecution: "sequential",
      transformContext: async (messages) => compactAgentContext(messages, options.compaction),
      convertToLlm: (messages) => defaultConvertToLlm(messages),
      beforeToolCall: options.beforeToolCall,
      afterToolCall: options.afterToolCall,
      getSteeringMessages: options.getSteeringMessages,
      getFollowUpMessages: options.getFollowUpMessages,
      finishTurn: async (turn) => {
        turns += 1;
        lastAssistant = turn.message;
        if (turn.message.model && turn.message.model !== "configured-llm") {
          lastModel = turn.message.model;
        }
        return undefined;
      },
    };

    let newMessages: AgentMessage[];
    try {
      newMessages = await runtime.runAgentLoop(
        prompts,
        context,
        config,
        async (event) => {
          if (options.onEvent) {
            await options.onEvent(event);
          }
        },
        combinedSignal,
        streamFn,
      );
    } finally {
      clearTimeout(timer);
    }

    const finalAssistant =
      lastAssistant ??
      [...newMessages]
        .reverse()
        .find((msg): msg is AssistantMessage => msg.role === "assistant") ??
      null;

    const userAborted = Boolean(options.signal?.aborted);
    const aborted = !timedOut && (userAborted || finalAssistant?.stopReason === "aborted");
    const errorMessage =
      !timedOut && finalAssistant?.stopReason === "error" ? finalAssistant.errorMessage : undefined;

    return {
      newMessages,
      finalAssistantMessage: finalAssistant,
      model:
        lastModel ||
        (finalAssistant?.model && finalAssistant.model !== "configured-llm" ? finalAssistant.model : ""),
      turns,
      timedOut,
      aborted,
      errorMessage,
    };
  }
}
