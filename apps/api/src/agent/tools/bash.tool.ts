import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentTool, AgentToolUpdateCallback } from "../kernel/pi-loader";
import { IntelBridgeRunContext, IntelBridgeService } from "../workspace/intel-bridge.service";
import { WorkspacePathGuard } from "../workspace/workspace-guard";

export type AgentSandboxMode = "restricted" | "bwrap" | "basic";

const MAX_OUTPUT_CHARS = 32_000;
const MAX_CHAIN_COMMANDS = 6;
const MAX_PIPE_STAGES = 6;
const DEFAULT_TIMEOUT_SEC = 30;
const MAX_TIMEOUT_SEC = 60;

export interface BashToolDeps {
  bridge: IntelBridgeService;
  runContext: IntelBridgeRunContext;
  sandboxMode?: AgentSandboxMode;
}

let cachedBwrapAvailable: boolean | null = null;

export function resolveSandboxMode(explicit?: AgentSandboxMode): AgentSandboxMode {
  const raw = (explicit ?? process.env.AGENT_SANDBOX_MODE ?? "restricted").trim().toLowerCase();
  if (raw === "bwrap") {
    return isBwrapAvailable() ? "bwrap" : "restricted";
  }
  if (raw === "basic") return "basic";
  return "restricted";
}

function isBwrapAvailable(): boolean {
  if (cachedBwrapAvailable !== null) return cachedBwrapAvailable;
  if (process.platform !== "linux") {
    cachedBwrapAvailable = false;
    return false;
  }
  const probe = spawnSync("bwrap", ["--ro-bind", "/", "/", "--unshare-net", "--", "/bin/true"], {
    stdio: "ignore",
    timeout: 3000,
  });
  cachedBwrapAvailable = probe.status === 0;
  return cachedBwrapAvailable;
}

export function createBashTool(deps: BashToolDeps): AgentTool {
  const mode = resolveSandboxMode(deps.sandboxMode);

  return {
    name: "bash",
    label: "执行命令",
    description:
      "在隔离工作区内执行命令。用于调用 intel 域命令（intel groups / sources / articles search / articles get / reports list / reports pull / reports create / reports update）以及安全文本统计管道（cat / head / tail / wc / grep / rg / sort / uniq / cut / jq / ls / find）。",
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "要执行的命令行，例如 intel articles search --after 2026-08-01T00:00:00+08:00 --limit 30",
        },
        timeoutSec: {
          type: "integer",
          minimum: 1,
          maximum: MAX_TIMEOUT_SEC,
          description: "超时秒数（默认 30，上限 60）",
        },
      },
      required: ["command"],
      additionalProperties: false,
    },
    execute: async (_toolCallId, rawParams, signal, onUpdate) => {
      const params = rawParams as { command: string; timeoutSec?: number };
      const command = params.command?.trim();
      if (!command) {
        throw new Error("command 不能为空");
      }
      if (signal?.aborted) {
        throw new Error("命令执行已中止");
      }

      const timeoutMs =
        Math.min(Math.max(1, Math.trunc(params.timeoutSec ?? DEFAULT_TIMEOUT_SEC)), MAX_TIMEOUT_SEC) * 1000;

      if (mode === "restricted") {
        return runRestrictedCommand(command, deps, signal, onUpdate);
      }
      return runSubprocessCommand(command, mode, timeoutMs, deps, signal, onUpdate);
    },
  };
}

interface CommandExecutionDetails {
  command: string;
  sandboxMode: AgentSandboxMode;
  exitCode: number;
  truncated: boolean;
  intelAction?: string;
  intelSummary?: string;
}

async function runRestrictedCommand(
  command: string,
  deps: BashToolDeps,
  signal: AbortSignal | undefined,
  onUpdate: AgentToolUpdateCallback | undefined,
) {
  const statements = parseCommandChain(command);
  if (statements.length > MAX_CHAIN_COMMANDS) {
    throw new Error(`单次命令链最多支持 ${MAX_CHAIN_COMMANDS} 段`);
  }

  const outputs: string[] = [];
  let lastIntelAction: string | undefined;
  let lastIntelSummary: string | undefined;

  for (const stmt of statements) {
    if (signal?.aborted) throw new Error("命令执行已中止");
    if (stmt.stages.length > MAX_PIPE_STAGES) {
      throw new Error(`单条管道最多支持 ${MAX_PIPE_STAGES} 级`);
    }

    let stdin = "";
    for (let stageIndex = 0; stageIndex < stmt.stages.length; stageIndex += 1) {
      if (signal?.aborted) throw new Error("命令执行已中止");
      const rawTokens = stmt.stages[stageIndex];
      if (!rawTokens.length) {
        throw new Error("管道中存在空命令段");
      }
      const cmdName = rawTokens[0];
      const rawArgs = rawTokens.slice(1);

      if (cmdName === "intel") {
        onUpdate?.({
          content: [{ type: "text", text: `正在执行 intel ${rawArgs.slice(0, 2).join(" ")}…` }],
          details: { command, sandboxMode: "restricted" },
        });
        const result = await deps.bridge.runIntelArgv(deps.runContext, rawArgs);
        if ("help" in result) {
          stdin = result.output;
        } else {
          lastIntelAction = result.action;
          lastIntelSummary = result.summary;
          stdin = result.output;
        }
        continue;
      }

      const expandedArgs = await expandWorkspaceGlobs(rawArgs, deps.runContext.guard);
      stdin = await executeSafeBuiltin(cmdName, expandedArgs, stdin, deps.runContext.guard);
    }

    if (stdin.trim()) {
      outputs.push(stdin.trimEnd());
    }
  }

  const joined = outputs.join("\n");
  const { text, truncated } = truncateOutput(joined || "（命令执行成功，无输出）");
  const details: CommandExecutionDetails = {
    command,
    sandboxMode: "restricted",
    exitCode: 0,
    truncated,
    ...(lastIntelAction ? { intelAction: lastIntelAction } : {}),
    ...(lastIntelSummary ? { intelSummary: lastIntelSummary } : {}),
  };

  return {
    content: [{ type: "text" as const, text }],
    details,
  };
}

async function runSubprocessCommand(
  command: string,
  mode: "bwrap" | "basic",
  timeoutMs: number,
  deps: BashToolDeps,
  signal: AbortSignal | undefined,
  onUpdate: AgentToolUpdateCallback | undefined,
) {
  const bridgeHandle = await deps.bridge.openRunBridge(deps.runContext);
  const binDir = await ensureIntelBinShim();

  try {
    const cliScript = resolveIntelCliPath();
    let execFile: string;
    let execArgs: string[];
    let env: NodeJS.ProcessEnv;

    if (mode === "bwrap") {
      execFile = "bwrap";
      execArgs = [
        "--unshare-all",
        "--unshare-net",
        "--die-with-parent",
        "--ro-bind",
        "/usr",
        "/usr",
        "--ro-bind",
        "/lib",
        "/lib",
        "--ro-bind-try",
        "/lib64",
        "/lib64",
        "--ro-bind",
        "/bin",
        "/bin",
        "--ro-bind",
        path.dirname(process.execPath),
        path.dirname(process.execPath),
        "--ro-bind",
        path.dirname(cliScript),
        "/opt/wec-intel-cli",
        "--ro-bind",
        binDir,
        "/opt/wec-bin",
        "--bind",
        deps.runContext.workspaceDir,
        "/workspace",
        "--bind",
        bridgeHandle.socketPath,
        "/run/intel.sock",
        "--chdir",
        "/workspace",
        "--",
        "/bin/sh",
        "-c",
        command,
      ];
      env = {
        PATH: `/opt/wec-bin:${path.dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: "/workspace",
        TMPDIR: "/workspace/scratch",
        LANG: "C.UTF-8",
        INTEL_BRIDGE_SOCK: "/run/intel.sock",
        INTEL_BRIDGE_TOKEN: bridgeHandle.token,
        INTEL_CLI_SCRIPT: "/opt/wec-intel-cli/intel-cli.mjs",
      };
    } else {
      execFile = "/bin/sh";
      execArgs = ["-c", command];
      env = {
        PATH: `${binDir}:${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
        HOME: deps.runContext.workspaceDir,
        TMPDIR: path.join(deps.runContext.workspaceDir, "scratch"),
        LANG: "C.UTF-8",
        INTEL_BRIDGE_SOCK: bridgeHandle.socketPath,
        INTEL_BRIDGE_TOKEN: bridgeHandle.token,
        INTEL_CLI_SCRIPT: cliScript,
      };
    }

    const result = await spawnBuffered(execFile, execArgs, {
      cwd: mode === "basic" ? deps.runContext.workspaceDir : undefined,
      env,
      timeoutMs,
      signal,
      onChunk: (chunkText) => {
        onUpdate?.({
          content: [{ type: "text", text: chunkText.slice(-1000) }],
          details: { command, sandboxMode: mode },
        });
      },
    });

    const combined = [result.stdout.trimEnd(), result.stderr.trimEnd()].filter(Boolean).join("\n");
    const { text, truncated } = truncateOutput(combined || "（命令执行完成，无输出）");

    if (result.exitCode !== 0) {
      throw new Error(`命令退出码 ${result.exitCode}：\n${text}`);
    }

    const details: CommandExecutionDetails = {
      command,
      sandboxMode: mode,
      exitCode: result.exitCode,
      truncated,
    };
    return {
      content: [{ type: "text" as const, text }],
      details,
    };
  } finally {
    await bridgeHandle.close();
  }
}

interface ParsedStatement {
  stages: string[][];
}

/**
 * Tokenizes a restricted command line supporting single/double quotes, `|`, `&&`, and `;`.
 * Explicitly blocks shell expansion/subshells (`$(...)`, backticks), I/O redirection, and backgrounding.
 */
export function parseCommandChain(command: string): ParsedStatement[] {
  const statements: ParsedStatement[] = [];
  let currentStages: string[][] = [];
  let currentTokens: string[] = [];
  let current = "";
  let hasToken = false;
  let quote: "'" | '"' | null = null;

  const pushToken = () => {
    if (hasToken) {
      currentTokens.push(current);
      current = "";
      hasToken = false;
    }
  };
  const pushStage = () => {
    pushToken();
    if (currentTokens.length) {
      currentStages.push(currentTokens);
      currentTokens = [];
    }
  };
  const pushStatement = () => {
    pushStage();
    if (currentStages.length) {
      statements.push({ stages: currentStages });
      currentStages = [];
    }
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const next = command[i + 1];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\" && next !== undefined) {
        current += next;
        i += 1;
      } else if (ch === "`" || (ch === "$" && next === "(")) {
        throw new Error("受控沙箱禁止命令替换（`...` 或 $(...)）");
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }

    if (ch === "\\" && next !== undefined) {
      current += next;
      hasToken = true;
      i += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }

    if (ch === "`" || (ch === "$" && next === "(")) {
      throw new Error("受控沙箱禁止命令替换（`...` 或 $(...)）");
    }

    if (ch === ">" || ch === "<") {
      throw new Error("受控沙箱禁止 Shell 重定向（>/<）；写文件请使用 write 或 edit 工具");
    }

    if (ch === "|") {
      if (next === "|") {
        throw new Error("受控沙箱暂不支持 || 条件分支，请拆分执行");
      }
      pushStage();
      continue;
    }

    if (ch === "&") {
      if (next === "&") {
        pushStatement();
        i += 1;
        continue;
      }
      throw new Error("受控沙箱禁止后台执行符（&）");
    }

    if (ch === ";") {
      pushStatement();
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (quote) {
    throw new Error(`命令引号未闭合（缺少 ${quote}）`);
  }

  pushStatement();
  if (!statements.length) {
    throw new Error("空命令");
  }
  return statements;
}

async function expandWorkspaceGlobs(args: string[], guard: WorkspacePathGuard): Promise<string[]> {
  const expanded: string[] = [];
  for (const arg of args) {
    if (!arg.startsWith("-") && (arg.includes("*") || arg.includes("?"))) {
      const matched = await matchWorkspaceGlob(arg, guard);
      if (matched.length) {
        expanded.push(...matched);
        continue;
      }
    }
    expanded.push(arg);
  }
  return expanded;
}

async function matchWorkspaceGlob(pattern: string, guard: WorkspacePathGuard): Promise<string[]> {
  const normalized = pattern.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  const dirPart = slash >= 0 ? normalized.slice(0, slash) || "." : ".";
  const nameGlob = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  if (dirPart.includes("*") || dirPart.includes("?")) {
    return [];
  }
  const { absPath, relPath } = await guard.resolveReadPath(dirPart);
  const regex = globToRegExp(nameGlob);
  const entries = await fs.readdir(absPath, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => !entry.isSymbolicLink() && regex.test(entry.name))
    .map((entry) => (relPath === "." ? entry.name : `${relPath}/${entry.name}`))
    .sort();
}

async function executeSafeBuiltin(
  cmd: string,
  args: string[],
  stdin: string,
  guard: WorkspacePathGuard,
): Promise<string> {
  switch (cmd) {
    case "pwd":
      return "/workspace";
    case "echo":
      return args.join(" ");
    case "ls":
      return builtinLs(args, guard);
    case "find":
      return builtinFind(args, guard);
    case "cat":
      return builtinCat(args, stdin, guard);
    case "head":
      return builtinHeadTail(args, stdin, guard, "head");
    case "tail":
      return builtinHeadTail(args, stdin, guard, "tail");
    case "wc":
      return builtinWc(args, stdin, guard);
    case "grep":
    case "rg":
      return builtinGrep(args, stdin, guard);
    case "sort":
      return builtinSort(args, stdin, guard);
    case "uniq":
      return builtinUniq(args, stdin, guard);
    case "cut":
      return builtinCut(args, stdin, guard);
    case "jq":
      return builtinJq(args, stdin, guard);
    default:
      throw new Error(
        `受控沙箱不支持命令 "${cmd}"。可用命令：intel、cat、head、tail、wc、grep、rg、sort、uniq、cut、jq、ls、find、pwd、echo。读写文件请用 read/write/edit 工具。`,
      );
  }
}

async function readInputs(fileArgs: string[], stdin: string, guard: WorkspacePathGuard): Promise<string> {
  if (!fileArgs.length) return stdin;
  const parts: string[] = [];
  for (const fileArg of fileArgs) {
    const { absPath, relPath } = await guard.resolveReadPath(fileArg);
    const stat = await fs.stat(absPath).catch(() => null);
    if (!stat) throw new Error(`文件不存在：${relPath}`);
    if (stat.isDirectory()) throw new Error(`${relPath} 是目录`);
    parts.push(await fs.readFile(absPath, "utf8"));
  }
  return parts.join("\n");
}

async function builtinLs(args: string[], guard: WorkspacePathGuard): Promise<string> {
  const target = args.find((a) => !a.startsWith("-")) ?? ".";
  const { absPath, relPath } = await guard.resolveReadPath(target);
  const stat = await fs.stat(absPath).catch(() => null);
  if (!stat) throw new Error(`路径不存在：${relPath}`);
  if (!stat.isDirectory()) return relPath;
  const entries = await fs.readdir(absPath, { withFileTypes: true });
  return entries
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
    .sort()
    .join("\n");
}

async function builtinFind(args: string[], guard: WorkspacePathGuard): Promise<string> {
  let rootArg = ".";
  let nameRegex: RegExp | null = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-name" && args[i + 1]) {
      nameRegex = globToRegExp(args[i + 1]);
      i += 1;
    } else if (!args[i].startsWith("-")) {
      rootArg = args[i];
    }
  }
  const { absPath } = await guard.resolveReadPath(rootArg);
  const results: string[] = [];
  const stack = [absPath];
  while (stack.length && results.length < 300) {
    const dir = stack.pop()!;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const rel = await guard.toRelative(full);
      if (!nameRegex || nameRegex.test(entry.name)) {
        results.push(entry.isDirectory() ? `${rel}/` : rel);
      }
      if (entry.isDirectory()) stack.push(full);
    }
  }
  return results.sort().join("\n");
}

async function builtinCat(args: string[], stdin: string, guard: WorkspacePathGuard): Promise<string> {
  const files = args.filter((a) => !a.startsWith("-"));
  return readInputs(files, stdin, guard);
}

async function builtinHeadTail(
  args: string[],
  stdin: string,
  guard: WorkspacePathGuard,
  mode: "head" | "tail",
): Promise<string> {
  let count = 20;
  const files: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "-n" && args[i + 1]) {
      count = Math.max(1, Number(args[i + 1]) || 20);
      i += 1;
    } else if (/^-\d+$/.test(a)) {
      count = Math.max(1, Number(a.slice(1)) || 20);
    } else if (!a.startsWith("-")) {
      files.push(a);
    }
  }
  const text = await readInputs(files, stdin, guard);
  const lines = text.split(/\r?\n/);
  const sliced = mode === "head" ? lines.slice(0, count) : lines.slice(-count);
  return sliced.join("\n");
}

async function builtinWc(args: string[], stdin: string, guard: WorkspacePathGuard): Promise<string> {
  const flags = new Set<string>();
  const files: string[] = [];
  for (const a of args) {
    if (a.startsWith("-") && a.length > 1) {
      for (const ch of a.slice(1)) flags.add(ch);
    } else {
      files.push(a);
    }
  }
  const text = await readInputs(files, stdin, guard);
  const lines = text ? text.replace(/\n$/, "").split(/\r?\n/).length : 0;
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const bytes = Buffer.byteLength(text, "utf8");
  if (flags.size === 1) {
    if (flags.has("l")) return String(lines);
    if (flags.has("w")) return String(words);
    if (flags.has("c")) return String(bytes);
  }
  return `${lines} ${words} ${bytes}`;
}

async function builtinGrep(args: string[], stdin: string, guard: WorkspacePathGuard): Promise<string> {
  let ignoreCase = false;
  let invert = false;
  let countOnly = false;
  let lineNumbers = false;
  let fixed = false;
  const positionals: string[] = [];

  for (const a of args) {
    if (a.startsWith("-") && a.length > 1 && !positionals.length) {
      for (const ch of a.slice(1)) {
        if (ch === "i") ignoreCase = true;
        else if (ch === "v") invert = true;
        else if (ch === "c") countOnly = true;
        else if (ch === "n") lineNumbers = true;
        else if (ch === "F") fixed = true;
      }
    } else {
      positionals.push(a);
    }
  }

  const pattern = positionals[0];
  if (!pattern) throw new Error("grep 缺少匹配模式");
  const fileArgs = positionals.slice(1);
  const regex = new RegExp(fixed ? escapeRegExp(pattern) : pattern, ignoreCase ? "i" : "");

  if (!fileArgs.length) {
    const lines = stdin.split(/\r?\n/);
    const matched: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const hit = regex.test(lines[i]);
      if (hit !== invert) {
        matched.push(lineNumbers ? `${i + 1}:${lines[i]}` : lines[i]);
      }
    }
    return countOnly ? String(matched.length) : matched.join("\n");
  }

  const showFilePrefix = fileArgs.length > 1;
  const output: string[] = [];
  for (const fileArg of fileArgs) {
    const { absPath, relPath } = await guard.resolveReadPath(fileArg);
    const stat = await fs.stat(absPath).catch(() => null);
    if (!stat || stat.isDirectory()) continue;
    const content = await fs.readFile(absPath, "utf8");
    const lines = content.split(/\r?\n/);
    let fileHits = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const hit = regex.test(lines[i]);
      if (hit !== invert) {
        fileHits += 1;
        if (!countOnly) {
          const prefix = [showFilePrefix ? relPath : "", lineNumbers ? String(i + 1) : ""]
            .filter(Boolean)
            .join(":");
          output.push(prefix ? `${prefix}:${lines[i]}` : lines[i]);
        }
      }
    }
    if (countOnly) {
      output.push(showFilePrefix ? `${relPath}:${fileHits}` : String(fileHits));
    }
  }
  return output.join("\n");
}

async function builtinSort(args: string[], stdin: string, guard: WorkspacePathGuard): Promise<string> {
  let reverse = false;
  let unique = false;
  let numeric = false;
  const files: string[] = [];
  for (const a of args) {
    if (a.startsWith("-") && a.length > 1) {
      for (const ch of a.slice(1)) {
        if (ch === "r") reverse = true;
        else if (ch === "u") unique = true;
        else if (ch === "n") numeric = true;
      }
    } else {
      files.push(a);
    }
  }
  const text = await readInputs(files, stdin, guard);
  let lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  if (unique) lines = [...new Set(lines)];
  lines.sort((a, b) => {
    const diff = numeric ? (parseFloat(a.trim()) || 0) - (parseFloat(b.trim()) || 0) : a.localeCompare(b);
    return reverse ? -diff : diff;
  });
  return lines.join("\n");
}

async function builtinUniq(args: string[], stdin: string, guard: WorkspacePathGuard): Promise<string> {
  let count = false;
  const files: string[] = [];
  for (const a of args) {
    if (a === "-c") count = true;
    else if (!a.startsWith("-")) files.push(a);
  }
  const text = await readInputs(files, stdin, guard);
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    let j = i + 1;
    while (j < lines.length && lines[j] === lines[i]) j += 1;
    out.push(count ? `${String(j - i).padStart(4, " ")} ${lines[i]}` : lines[i]);
    i = j;
  }
  return out.join("\n");
}

async function builtinCut(args: string[], stdin: string, guard: WorkspacePathGuard): Promise<string> {
  let delimiter = "\t";
  let fieldSpec = "1";
  const files: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-d" && args[i + 1] !== undefined) {
      delimiter = args[i + 1];
      i += 1;
    } else if (args[i] === "-f" && args[i + 1] !== undefined) {
      fieldSpec = args[i + 1];
      i += 1;
    } else if (!args[i].startsWith("-")) {
      files.push(args[i]);
    }
  }
  const fieldIndexes = fieldSpec
    .split(",")
    .map((f) => Math.max(1, Number(f) || 1) - 1);
  const text = await readInputs(files, stdin, guard);
  return text
    .split(/\r?\n/)
    .map((line) => {
      const cols = line.split(delimiter);
      return fieldIndexes.map((idx) => cols[idx] ?? "").join(delimiter);
    })
    .join("\n");
}

async function builtinJq(args: string[], stdin: string, guard: WorkspacePathGuard): Promise<string> {
  let rawOutput = false;
  const positionals: string[] = [];
  for (const a of args) {
    if (a === "-r" || a === "--raw-output") rawOutput = true;
    else if (!a.startsWith("-")) positionals.push(a);
  }
  const filter = positionals[0] ?? ".";
  const files = positionals.slice(1);
  const text = (await readInputs(files, stdin, guard)).trim();
  if (!text) return "";

  const items = parseJsonOrJsonl(text);
  const results: unknown[] = [];
  for (const item of items) {
    results.push(...applySimpleJqFilter(item, filter));
  }
  return results
    .map((val) => {
      if (rawOutput && typeof val === "string") return val;
      return typeof val === "string" ? JSON.stringify(val) : JSON.stringify(val, null, 2);
    })
    .join("\n");
}

function parseJsonOrJsonl(text: string): unknown[] {
  try {
    return [JSON.parse(text)];
  } catch {
    return text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  }
}

function applySimpleJqFilter(root: unknown, rawFilter: string): unknown[] {
  const filter = rawFilter.trim();
  if (filter === ".") return [root];
  if (filter === "length") {
    if (Array.isArray(root) || typeof root === "string") return [root.length];
    if (root && typeof root === "object") return [Object.keys(root).length];
    return [0];
  }
  if (filter === "keys") {
    if (root && typeof root === "object" && !Array.isArray(root)) return [Object.keys(root)];
    return [[]];
  }

  // Support simple chained paths like `.articles[].source_name` or `.groups | length`
  const pipeParts = filter.split("|").map((p) => p.trim()).filter(Boolean);
  let current: unknown[] = [root];
  for (const part of pipeParts) {
    if (part === "length") {
      current = current.map((v) =>
        Array.isArray(v) || typeof v === "string" ? v.length : v && typeof v === "object" ? Object.keys(v).length : 0,
      );
      continue;
    }
    if (part === "keys") {
      current = current.map((v) => (v && typeof v === "object" ? Object.keys(v) : []));
      continue;
    }
    const nextValues: unknown[] = [];
    const tokens = part.replace(/^\./, "").split(".").filter(Boolean);
    for (const val of current) {
      let acc: unknown[] = [val];
      for (const tok of tokens) {
        const expandArray = tok.endsWith("[]");
        const key = expandArray ? tok.slice(0, -2) : tok;
        const nextAcc: unknown[] = [];
        for (const node of acc) {
          const picked = key
            ? node && typeof node === "object" && !Array.isArray(node)
              ? (node as Record<string, unknown>)[key]
              : null
            : node;
          if (expandArray) {
            if (Array.isArray(picked)) nextAcc.push(...picked);
          } else {
            nextAcc.push(picked);
          }
        }
        acc = nextAcc;
      }
      nextValues.push(...acc);
    }
    current = nextValues;
  }
  return current;
}

function truncateOutput(raw: string): { text: string; truncated: boolean } {
  if (raw.length <= MAX_OUTPUT_CHARS) {
    return { text: raw, truncated: false };
  }
  const omitted = raw.length - MAX_OUTPUT_CHARS;
  return {
    text: `[输出已截断：省略前 ${omitted} 字符，保留最后 ${MAX_OUTPUT_CHARS} 字符]\n${raw.slice(-MAX_OUTPUT_CHARS)}`,
    truncated: true,
  };
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveIntelCliPath(): string {
  return path.resolve(__dirname, "..", "cli", "intel-cli.mjs");
}

let cachedBinDirPromise: Promise<string> | null = null;

function ensureIntelBinShim(): Promise<string> {
  if (!cachedBinDirPromise) {
    cachedBinDirPromise = (async () => {
      const dir = path.join(os.tmpdir(), "wec-work-intel-bin");
      await fs.mkdir(dir, { recursive: true, mode: 0o755 });
      const shimPath = path.join(dir, "intel");
      const shim = `#!/bin/sh\nexec "${process.execPath}" "$INTEL_CLI_SCRIPT" "$@"\n`;
      await fs.writeFile(shimPath, shim, { mode: 0o755 });
      return dir;
    })();
  }
  return cachedBinDirPromise;
}

function spawnBuffered(
  file: string,
  args: string[],
  options: {
    cwd?: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    signal?: AbortSignal;
    onChunk?: (text: string) => void;
  },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const killTree = () => {
      if (child.pid && process.platform !== "win32") {
        try {
          process.kill(-child.pid, "SIGKILL");
          return;
        } catch {
          // fallback
        }
      }
      child.kill("SIGKILL");
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killTree();
      reject(new Error(`命令执行超时（${Math.round(options.timeoutMs / 1000)}s）`));
    }, options.timeoutMs);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killTree();
      reject(new Error("命令执行已中止"));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const cap = MAX_OUTPUT_CHARS * 2;
    child.stdout?.on("data", (buf: Buffer) => {
      const text = buf.toString("utf8");
      stdout = (stdout + text).slice(-cap);
      options.onChunk?.(text);
    });
    child.stderr?.on("data", (buf: Buffer) => {
      const text = buf.toString("utf8");
      stderr = (stderr + text).slice(-cap);
    });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ stdout, stderr, exitCode: code ?? 1 });
    });
  });
}
