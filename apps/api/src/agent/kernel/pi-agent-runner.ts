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
  maxTurns?: number;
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
  reachedMaxTurns: boolean;
  aborted: boolean;
  errorMessage?: string;
}

const DEFAULT_MAX_TURNS = Math.max(Number(process.env.AGENT_MAX_TURNS ?? 16), 1);

/**
 * Minimal execution kernel powered directly by `@earendil-works/pi-agent-core`'s
 * `runAgentLoop`. Contains zero market-report business logic: it only orchestrates
 * the turn loop, context compaction, schema-validated tool calls, hooks, and events.
 */
@Injectable()
export class PiAgentRunner {
  constructor(private readonly llm: LlmService) {}

  async run(options: PiAgentRunOptions): Promise<PiAgentRunResult> {
    const runtime = await loadPiRuntime();
    const maxTurns = Math.max(options.maxTurns ?? DEFAULT_MAX_TURNS, 1);
    const model = buildPlaceholderModel();
    const streamFn = createLlmStreamFn(this.llm, runtime, {
      preferStreaming: options.preferStreaming,
    });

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
    let reachedMaxTurns = false;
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
        if (turn.message.stopReason === "error" || turn.message.stopReason === "aborted") {
          return undefined;
        }
        if (turn.toolResults.length > 0 && turns >= maxTurns) {
          reachedMaxTurns = true;
          return { action: "end" };
        }
        return undefined;
      },
    };

    const newMessages = await runtime.runAgentLoop(
      prompts,
      context,
      config,
      async (event) => {
        if (options.onEvent) {
          await options.onEvent(event);
        }
      },
      options.signal,
      streamFn,
    );

    const finalAssistant =
      lastAssistant ??
      [...newMessages]
        .reverse()
        .find((msg): msg is AssistantMessage => msg.role === "assistant") ??
      null;

    const aborted =
      Boolean(options.signal?.aborted) || finalAssistant?.stopReason === "aborted";
    const errorMessage =
      finalAssistant?.stopReason === "error" ? finalAssistant.errorMessage : undefined;

    return {
      newMessages,
      finalAssistantMessage: finalAssistant,
      model: lastModel || (finalAssistant?.model && finalAssistant.model !== "configured-llm" ? finalAssistant.model : ""),
      turns,
      reachedMaxTurns,
      aborted,
      errorMessage,
    };
  }
}
