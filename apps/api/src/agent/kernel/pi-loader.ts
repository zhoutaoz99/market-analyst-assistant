import type * as PiAgentCore from "@earendil-works/pi-agent-core";
import type * as PiAi from "@earendil-works/pi-ai";

export type {
  AgentContext,
  AgentEvent,
  AgentEventSink,
  AgentLoopConfig,
  AgentMessage,
  AgentTool,
  AgentToolCall,
  AgentToolResult,
  AgentToolUpdateCallback,
  AfterToolCallContext,
  AfterToolCallResult,
  BeforeToolCallContext,
  BeforeToolCallResult,
  StreamFn,
} from "@earendil-works/pi-agent-core";

export type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  JsonObject,
  Message,
  Model,
  SimpleStreamOptions,
  SystemMessage,
  TextContent,
  ThinkingContent,
  Tool,
  ToolCall,
  ToolResultMessage,
  TranscriptContext,
  Usage,
  UserMessage,
} from "@earendil-works/pi-ai";

export interface PiRuntime {
  runAgentLoop: typeof PiAgentCore.runAgentLoop;
  runAgentLoopContinue: typeof PiAgentCore.runAgentLoopContinue;
  createAssistantMessageEventStream: typeof PiAi.createAssistantMessageEventStream;
  getCurrentSystemPrompt: typeof PiAi.getCurrentSystemPrompt;
  getCurrentTools: typeof PiAi.getCurrentTools;
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const importEsm = require("./pi-esm-import.cjs") as <T>(specifier: string) => Promise<T>;

let runtimePromise: Promise<PiRuntime> | null = null;

export function loadPiRuntime(): Promise<PiRuntime> {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      // Load sequentially to avoid Jest VM ESM concurrent module-linking races on shared pi-ai.
      const ai = await importEsm<typeof PiAi>("@earendil-works/pi-ai");
      const core = await importEsm<typeof PiAgentCore>("@earendil-works/pi-agent-core");
      return {
        runAgentLoop: core.runAgentLoop,
        runAgentLoopContinue: core.runAgentLoopContinue,
        createAssistantMessageEventStream: ai.createAssistantMessageEventStream,
        getCurrentSystemPrompt: ai.getCurrentSystemPrompt,
        getCurrentTools: ai.getCurrentTools,
      };
    })();
  }
  return runtimePromise;
}
