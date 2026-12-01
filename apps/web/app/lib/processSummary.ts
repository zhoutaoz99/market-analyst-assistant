import type { AgentProcess, AgentToolEvent } from "./types";

const MARKDOWN_PREFIX_RE = /^\s*(?:(?:[>#]+|[-*+]|\d+[.)])\s+)*/u;
const FIRST_SENTENCE_RE = /^.*?(?:[。！？!?]|\.(?=\s|$))/u;

const SHELL_TOOL_NAMES = new Set(["bash", "execute", "shell", "run_command"]);
const DETAIL_PATH_KEYS = ["path", "file_path", "filepath", "filename"];
const DETAIL_TEXT_KEYS = ["pattern", "keyword", "query", "q", "name", "title", "reportId", "articleId", "description", "url"];

export interface ProcessToolItem {
  id: string;
  name: string;
  label: string;
  input?: Record<string, unknown>;
  status: "running" | "done" | "failed";
  summary?: string;
  output?: string;
}

export interface ProcessThinkingItem {
  id: string;
  turn: number;
  content: string;
  isStreaming?: boolean;
}

export type ProcessTimelineStep =
  | { kind: "tool"; item: ProcessToolItem }
  | { kind: "thinking"; item: ProcessThinkingItem };

export interface FileToolAction {
  kind: "created" | "updated";
  path: string;
  name: string;
}

export interface ToolActionStats {
  created: number;
  updated: number;
  commands: number;
  other: number;
}

export function pathBasename(rawPath: string): string {
  const cleaned = rawPath.replace(/\\/g, "/").replace(/\/+$/g, "");
  if (!cleaned || cleaned === ".") return cleaned || ".";
  const idx = cleaned.lastIndexOf("/");
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export function thinkingTitle(content: string, maxChars = 48): string {
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine
      .replace(MARKDOWN_PREFIX_RE, "")
      .replace(/[*_`~]/gu, "")
      .trim();
    if (!line) continue;
    const sentence = (line.match(FIRST_SENTENCE_RE)?.[0] ?? line).trim();
    const chars = Array.from(sentence);
    return chars.length > maxChars
      ? `${chars.slice(0, maxChars - 1).join("")}…`
      : sentence;
  }
  return "";
}

export function oneLine(text: string, maxChars: number): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  const chars = Array.from(flat);
  return chars.length > maxChars
    ? `${chars.slice(0, maxChars - 1).join("")}…`
    : flat;
}

export function isShellTool(toolName: string | undefined): boolean {
  return SHELL_TOOL_NAMES.has((toolName ?? "").trim().toLowerCase());
}

export function shellCommand(toolName: string | undefined, input?: Record<string, unknown>): string {
  if (!isShellTool(toolName) || !input) return "";
  const command = input.command ?? input.cmd;
  return typeof command === "string" ? command.trim() : "";
}

export function fileToolAction(toolName: string | undefined, input?: Record<string, unknown>): FileToolAction | null {
  const base = (toolName ?? "").trim().toLowerCase();
  const kind =
    base === "write" || base === "write_file"
      ? "created"
      : base === "edit" || base === "edit_file"
        ? "updated"
        : null;
  if (!kind || !input) return null;
  for (const key of DETAIL_PATH_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) {
      const normalized = value.trim();
      return { kind, path: normalized, name: pathBasename(normalized) };
    }
  }
  return null;
}

export function resolveBaseToolLabel(toolName: string | undefined, fallbackLabel?: string): string {
  const base = (toolName ?? "").trim().toLowerCase();
  const labels: Record<string, string> = {
    read: "读取文件",
    read_file: "读取文件",
    write: "创建文件",
    write_file: "创建文件",
    edit: "编辑文件",
    edit_file: "编辑文件",
    bash: "执行指令",
    execute: "执行指令",
    shell: "执行指令",
    grep: "检索工作区",
    ls: "浏览目录",
    list_groups: "查询分组",
    list_sources: "查询公众号",
    search_articles: "检索文章",
    get_article: "读取文章",
    list_reports: "查询报告",
    get_report: "读取报告",
    create_report: "保存报告",
    update_report: "更新报告",
  };
  return labels[base] ?? fallbackLabel ?? toolName ?? "工具";
}

export function toolStepDetail(
  toolName: string | undefined,
  input?: Record<string, unknown>,
  maxChars = 80,
): string {
  const cmd = shellCommand(toolName, input);
  if (cmd) return oneLine(cmd, maxChars);
  if (!input) return "";
  const base = (toolName ?? "").trim().toLowerCase();
  if (base === "grep" && typeof input.pattern === "string" && input.pattern.trim()) {
    const scope = typeof input.path === "string" && input.path.trim() && input.path.trim() !== "." ? ` (${input.path.trim()})` : "";
    return oneLine(`${input.pattern.trim()}${scope}`, maxChars);
  }
  for (const key of DETAIL_PATH_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) {
      const trimmed = value.trim();
      return base === "ls" ? trimmed : pathBasename(trimmed) || trimmed;
    }
  }
  for (const key of DETAIL_TEXT_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) {
      return oneLine(value.replace(/^https?:\/\//u, ""), maxChars);
    }
  }
  return "";
}

export function summarizeToolActions(tools: ReadonlyArray<ProcessToolItem>): ToolActionStats {
  const created = new Set<string>();
  const updated = new Set<string>();
  let commands = 0;
  let other = 0;

  for (const tool of tools) {
    const action = tool.status === "failed" ? null : fileToolAction(tool.name, tool.input);
    if (action) {
      (action.kind === "created" ? created : updated).add(action.path);
    } else if (isShellTool(tool.name)) {
      commands += 1;
    } else {
      other += 1;
    }
  }

  for (const p of created) {
    updated.delete(p);
  }

  return {
    created: created.size,
    updated: updated.size,
    commands,
    other,
  };
}

export function buildProcessSummaryHeadline(
  tools: ReadonlyArray<ProcessToolItem>,
  thinkingCount: number,
): string {
  const toolCount = tools.length;
  const stats = summarizeToolActions(tools);

  const actionParts: string[] = [];
  if (stats.created > 0) actionParts.push(`已创建 ${stats.created} 个文件`);
  if (stats.updated > 0) actionParts.push(`已更新 ${stats.updated} 个文件`);
  if (stats.commands > 0) actionParts.push(`已执行 ${stats.commands} 条命令`);
  if (actionParts.length > 0 && stats.other > 0) {
    actionParts.push(`调用 ${stats.other} 次工具`);
  }

  if (actionParts.length > 0) {
    return actionParts.join("，");
  }
  if (toolCount > 0 && thinkingCount > 0) {
    return `已调用 ${toolCount} 次工具，${thinkingCount} 次深度思考`;
  }
  if (toolCount > 0) {
    return `已调用 ${toolCount} 次工具`;
  }
  if (thinkingCount > 0) {
    return `${thinkingCount} 次深度思考`;
  }
  return "执行过程";
}

export function buildTimelineFromProcess(
  process?: AgentProcess,
  legacyTools: AgentToolEvent[] = [],
): ProcessTimelineStep[] {
  const tools = process?.tools ?? legacyTools;
  const thoughts = process?.thoughts ?? [];
  const hasTurnInfo = tools.some((t) => typeof t.turn === "number");

  if (!hasTurnInfo) {
    const steps: ProcessTimelineStep[] = [];
    thoughts.forEach((thought, idx) => {
      if (thought.content.trim()) {
        steps.push({
          kind: "thinking",
          item: { id: `thought-${thought.turn}-${idx}`, turn: thought.turn, content: thought.content },
        });
      }
    });
    tools.forEach((tool, idx) => {
      steps.push({
        kind: "tool",
        item: toProcessToolItem(tool, idx),
      });
    });
    return steps;
  }

  const turns = new Set<number>();
  for (const thought of thoughts) turns.add(thought.turn);
  for (const tool of tools) turns.add(tool.turn ?? 0);
  const sortedTurns = [...turns].sort((a, b) => a - b);

  const steps: ProcessTimelineStep[] = [];
  for (const turn of sortedTurns) {
    thoughts
      .filter((t) => t.turn === turn && t.content.trim())
      .forEach((thought, idx) => {
        steps.push({
          kind: "thinking",
          item: { id: `thought-${turn}-${idx}`, turn, content: thought.content },
        });
      });
    tools
      .filter((t) => (t.turn ?? 0) === turn)
      .forEach((tool, idx) => {
        steps.push({
          kind: "tool",
          item: toProcessToolItem(tool, idx),
        });
      });
  }
  return steps;
}

export function formatRequestText(tool: ProcessToolItem): string {
  const cmd = shellCommand(tool.name, tool.input);
  if (cmd) return cmd;
  if (!tool.input || Object.keys(tool.input).length === 0) return "";
  try {
    return JSON.stringify(tool.input, null, 2);
  } catch {
    return String(tool.input);
  }
}

export function formatResponseText(tool: ProcessToolItem): string {
  if (tool.output?.trim()) return tool.output.trim();
  if (tool.summary?.trim()) return tool.summary.trim();
  return "";
}

export function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m ${total % 60}s`;
}

function toProcessToolItem(tool: AgentToolEvent, index: number): ProcessToolItem {
  return {
    id: tool.callId ?? `${tool.name}-${index}`,
    name: tool.name,
    label: tool.label,
    input: tool.input,
    status: tool.ok ? "done" : "failed",
    summary: tool.summary,
    output: tool.output,
  };
}
