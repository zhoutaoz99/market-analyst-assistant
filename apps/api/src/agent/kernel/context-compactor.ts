import type { AgentMessage, Message, ToolResultMessage } from "./pi-loader";

export interface ContextCompactionOptions {
  /** Number of most recent non-system messages kept verbatim without tool folding. */
  recentProtectedMessages?: number;
  /** Maximum characters allowed for an older toolResult before folding its middle. */
  maxOldToolResultChars?: number;
  /** Soft character budget across all non-system messages. */
  maxTotalChars?: number;
}

const DEFAULT_RECENT_PROTECTED = 8;
const DEFAULT_MAX_OLD_TOOL_RESULT_CHARS = 2400;
const DEFAULT_MAX_TOTAL_CHARS = 160_000;

/**
 * Pi `transformContext` implementation:
 * 1. Preserves every system message (including tool-declaration deltas).
 * 2. Folds oversized older tool results while keeping recent turns intact.
 * 3. Drops oldest atomic interaction units if total context exceeds the character budget,
 *    never breaking `assistant(toolCall)` <-> `toolResult` pairing.
 */
export function compactAgentContext(
  messages: AgentMessage[],
  options: ContextCompactionOptions = {},
): AgentMessage[] {
  const recentProtected = options.recentProtectedMessages ?? DEFAULT_RECENT_PROTECTED;
  const maxOldToolChars = options.maxOldToolResultChars ?? DEFAULT_MAX_OLD_TOOL_RESULT_CHARS;
  const maxTotalChars = options.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS;

  const systemMessages: AgentMessage[] = [];
  const conversation: AgentMessage[] = [];
  for (const msg of messages) {
    if (msg.role === "system") {
      systemMessages.push(msg);
    } else {
      conversation.push(msg);
    }
  }

  const protectedStart = Math.max(0, conversation.length - recentProtected);
  const foldedConversation = conversation.map((msg, index) => {
    if (index >= protectedStart || msg.role !== "toolResult") {
      return msg;
    }
    return foldToolResultMessage(msg, maxOldToolChars);
  });

  const units = groupIntoAtomicUnits(foldedConversation);
  let totalChars = units.reduce((sum, unit) => sum + estimateUnitChars(unit), 0);

  // Always preserve the latest user message (and everything after it) when possible,
  // and at minimum keep the last atomic unit.
  const lastUserUnitIndex = findLastUserUnitIndex(units);
  let startUnit = 0;
  while (totalChars > maxTotalChars && startUnit < units.length - 1) {
    if (lastUserUnitIndex > 0 && startUnit >= lastUserUnitIndex) {
      break;
    }
    totalChars -= estimateUnitChars(units[startUnit]);
    startUnit += 1;
  }

  // If even after dropping earlier turns we are still way over budget, trim older
  // completed tool batches inside the current turn (keeping the user prompt + last 2 units).
  const keptUnits = units.slice(startUnit);
  if (totalChars > maxTotalChars && keptUnits.length > 3) {
    const firstUnit = keptUnits[0];
    const tailUnits = keptUnits.slice(1);
    while (totalChars > maxTotalChars && tailUnits.length > 2) {
      const dropped = tailUnits.shift();
      if (dropped) totalChars -= estimateUnitChars(dropped);
    }
    return [...systemMessages, ...firstUnit, ...tailUnits.flat()];
  }

  return [...systemMessages, ...keptUnits.flat()];
}

/**
 * Pi `convertToLlm` implementation: keeps standard LLM transcript roles and filters
 * any app-only custom message types if introduced later.
 */
export function defaultConvertToLlm(messages: AgentMessage[]): Message[] {
  const result: Message[] = [];
  for (const message of messages) {
    if (
      message.role === "system" ||
      message.role === "user" ||
      message.role === "assistant" ||
      message.role === "toolResult"
    ) {
      result.push(message);
    }
  }
  return result;
}

function foldToolResultMessage(message: ToolResultMessage, maxChars: number): ToolResultMessage {
  const text = extractToolResultText(message);
  if (text.length <= maxChars) return message;
  const headSize = Math.min(Math.floor(maxChars * 0.65), 1600);
  const tailSize = Math.min(Math.floor(maxChars * 0.25), 600);
  const omitted = Math.max(0, text.length - headSize - tailSize);
  const compacted = [
    text.slice(0, headSize).trimEnd(),
    `\n... [上下文已折叠：原 ${message.toolName} 输出共 ${text.length} 字符，已省略中间 ${omitted} 字符；如需完整内容可重新使用 read/grep/bash 读取] ...\n`,
    text.slice(text.length - tailSize).trimStart(),
  ].join("");
  return {
    ...message,
    content: [{ type: "text", text: compacted }],
  };
}

function groupIntoAtomicUnits(messages: AgentMessage[]): AgentMessage[][] {
  const units: AgentMessage[][] = [];
  let index = 0;
  while (index < messages.length) {
    const current = messages[index];
    if (current.role === "assistant") {
      const hasToolCalls = current.content.some((block) => block.type === "toolCall");
      if (hasToolCalls) {
        const unit: AgentMessage[] = [current];
        index += 1;
        while (index < messages.length && messages[index].role === "toolResult") {
          unit.push(messages[index]);
          index += 1;
        }
        units.push(unit);
        continue;
      }
    }
    units.push([current]);
    index += 1;
  }
  return units;
}

function findLastUserUnitIndex(units: AgentMessage[][]): number {
  for (let i = units.length - 1; i >= 0; i -= 1) {
    if (units[i][0]?.role === "user") return i;
  }
  return -1;
}

function estimateUnitChars(unit: AgentMessage[]): number {
  return unit.reduce((sum, message) => sum + estimateMessageChars(message), 0);
}

function estimateMessageChars(message: AgentMessage): number {
  if (message.role === "user" || message.role === "system") {
    if (typeof message.content === "string") return message.content.length;
    return message.content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 256), 0);
  }
  if (message.role === "assistant") {
    return message.content.reduce((sum, block) => {
      if (block.type === "text") return sum + block.text.length;
      if (block.type === "thinking") return sum + block.thinking.length;
      if (block.type === "toolCall") return sum + block.name.length + JSON.stringify(block.arguments ?? {}).length;
      return sum;
    }, 0);
  }
  if (message.role === "toolResult") {
    return extractToolResultText(message).length;
  }
  return 0;
}

function extractToolResultText(message: ToolResultMessage): string {
  return message.content
    .map((block) => (block.type === "text" ? block.text : "[image]"))
    .join("\n");
}
