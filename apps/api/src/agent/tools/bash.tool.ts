import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentTool, AgentToolUpdateCallback } from "../kernel/pi-loader";
import { IntelBridgeRunContext, IntelBridgeService } from "../workspace/intel-bridge.service";
import { WorkspacePathGuard } from "../workspace/workspace-guard";

export type AgentSandboxMode = "auto" | "basic" | "bwrap" | "restricted";
type ResolvedSandboxMode = "basic" | "bwrap" | "restricted";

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

export function resolveSandboxMode(explicit?: AgentSandboxMode): ResolvedSandboxMode {
  const raw = (explicit ?? process.env.AGENT_SANDBOX_MODE ?? "auto").trim().toLowerCase();
  if (raw === "restricted") return "restricted";
  if (raw === "basic") return "basic";
  if (raw === "bwrap") {
    return isBwrapAvailable() ? "bwrap" : "basic";
  }
  // Default "auto": prefer OS-level bwrap sandbox on Linux when available, otherwise real shell with stripped env.
  return isBwrapAvailable() ? "bwrap" : "basic";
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
      "在会话工作区根目录执行 Shell 命令。可用于调用 intel 域命令（intel groups / sources / articles search / articles get / reports list / reports pull / reports create / reports update）以及标准文本/数据分析工具（grep / sed / awk / jq / wc / sort / uniq / python3 / node 等）。",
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
  let lastSucceeded = true;
  let lastError: Error | null = null;

  for (let stmtIndex = 0; stmtIndex < statements.length; stmtIndex += 1) {
    const stmt = statements[stmtIndex];
    const prevOp = stmtIndex > 0 ? statements[stmtIndex - 1].nextOp : undefined;
    if (prevOp === "and" && !lastSucceeded) {
      continue;
    }
    if (prevOp === "or" && lastSucceeded) {
      continue;
    }

    if (signal?.aborted) throw new Error("命令执行已中止");
    if (stmt.stages.length > MAX_PIPE_STAGES) {
      throw new Error(`单条管道最多支持 ${MAX_PIPE_STAGES} 级`);
    }

    try {
      let stdin = "";
      let wroteFileNote: string | undefined;

      for (let stageIndex = 0; stageIndex < stmt.stages.length; stageIndex += 1) {
        if (signal?.aborted) throw new Error("命令执行已中止");
        const stage = stmt.stages[stageIndex];
        if (!stage.tokens.length) {
          throw new Error("管道中存在空命令段");
        }

        if (stage.heredocStdin !== undefined) {
          stdin = stage.heredocStdin;
        } else if (stage.stdinFile) {
          const { absPath, relPath } = await deps.runContext.guard.resolveReadPath(stage.stdinFile);
          const stat = await fs.stat(absPath).catch(() => null);
          if (!stat || stat.isDirectory()) {
            throw new Error(`输入重定向文件不存在或为目录：${relPath}`);
          }
          stdin = await fs.readFile(absPath, "utf8");
        }

        const cmdName = stage.tokens[0];
        const rawArgs = stage.tokens.slice(1);
        let stageOutput = "";

        if (cmdName === "intel") {
          onUpdate?.({
            content: [{ type: "text", text: `正在执行 intel ${rawArgs.slice(0, 2).join(" ")}…` }],
            details: { command, sandboxMode: "restricted" },
          });
          const result = await deps.bridge.runIntelArgv(deps.runContext, rawArgs);
          if ("help" in result) {
            stageOutput = result.output;
          } else {
            lastIntelAction = result.action;
            lastIntelSummary = result.summary;
            stageOutput = result.output;
          }
        } else {
          const expandedArgs = await expandWorkspaceGlobs(rawArgs, deps.runContext.guard);
          stageOutput = await executeSafeBuiltin(cmdName, expandedArgs, stdin, deps.runContext.guard);
        }

        if (stage.discardStdout) {
          stdin = "";
        } else if (stage.stdoutFile) {
          const { absPath, relPath } = await deps.runContext.guard.resolveWritePath(stage.stdoutFile.path);
          let finalContent = stageOutput;
          if (stage.stdoutFile.append) {
            const existing = await fs.readFile(absPath, "utf8").catch(() => "");
            finalContent = existing
              ? `${existing.endsWith("\n") ? existing : `${existing}\n`}${stageOutput}`
              : stageOutput;
          }
          const normalizedFinal = finalContent && !finalContent.endsWith("\n") ? `${finalContent}\n` : finalContent;
          const byteLength = Buffer.byteLength(normalizedFinal, "utf8");
          await deps.runContext.guard.assertWriteQuota(absPath, byteLength);
          await fs.mkdir(path.dirname(absPath), { recursive: true });
          await fs.writeFile(absPath, normalizedFinal, "utf8");
          wroteFileNote = `已${stage.stdoutFile.append ? "追加" : "写入"} ${relPath}（${byteLength} 字节）`;
          stdin = "";
        } else {
          stdin = stageOutput;
        }
      }

      lastSucceeded = true;
      lastError = null;
      if (stdin.trim()) {
        outputs.push(stdin.trimEnd());
      } else if (wroteFileNote) {
        outputs.push(wroteFileNote);
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      if (isSecurityBoundaryError(err)) {
        throw err;
      }
      const suppressed = stmt.stages.some((s) => s.suppressStderr);
      lastSucceeded = false;
      lastError = err;
      if (stmt.nextOp === "or") {
        continue;
      }
      if (!suppressed) {
        throw err;
      }
    }
  }

  if (!lastSucceeded && lastError && !outputs.length) {
    // All statements failed without an `||` fallback (only possible when stderr was suppressed).
    outputs.push("");
  }

  const joined = outputs.filter(Boolean).join("\n");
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
      const extraPath = process.platform === "darwin" ? ":/opt/homebrew/bin" : "";
      env = {
        PATH: `${binDir}:${path.dirname(process.execPath)}${extraPath}:/usr/local/bin:/usr/bin:/bin`,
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

    const lastIntel = bridgeHandle.getLastResult();
    const details: CommandExecutionDetails = {
      command,
      sandboxMode: mode,
      exitCode: result.exitCode,
      truncated,
      ...(lastIntel ? { intelAction: lastIntel.action, intelSummary: lastIntel.summary } : {}),
    };
    return {
      content: [{ type: "text" as const, text }],
      details,
    };
  } finally {
    await bridgeHandle.close();
  }
}

interface ParsedStage {
  tokens: string[];
  stdinFile?: string;
  heredocStdin?: string;
  stdoutFile?: { path: string; append: boolean };
  discardStdout?: boolean;
  suppressStderr?: boolean;
}

interface ParsedStatement {
  stages: ParsedStage[];
  nextOp?: "and" | "or" | "seq";
}

interface PendingHeredoc {
  stage: ParsedStage;
  delimiter: string;
  stripTabs: boolean;
}

type RedirectKind = "stdout" | "stdout_append" | "stdin" | "stderr" | "both" | "heredoc" | "heredoc_strip";

/**
 * Tokenizes a restricted command line supporting single/double quotes, `|`, `&&`, `||`, `;`,
 * safe I/O redirection (`>`, `>>`, `<`, `<<EOF`, `2>/dev/null`, `2>&1`).
 * All file targets remain strictly validated by `WorkspacePathGuard` during execution.
 * Explicitly blocks shell command substitution (`$(...)`, backticks) and backgrounding (`&`).
 */
export function parseCommandChain(command: string): ParsedStatement[] {
  const statements: ParsedStatement[] = [];
  let currentStages: ParsedStage[] = [];
  let currentStage: ParsedStage = { tokens: [] };
  let current = "";
  let hasToken = false;
  let quote: "'" | '"' | null = null;
  let pendingRedirect: RedirectKind | null = null;
  const pendingHeredocs: PendingHeredoc[] = [];

  const applyToken = (token: string) => {
    if (!pendingRedirect) {
      currentStage.tokens.push(token);
      return;
    }
    const kind = pendingRedirect;
    pendingRedirect = null;

    if (kind === "heredoc" || kind === "heredoc_strip") {
      pendingHeredocs.push({
        stage: currentStage,
        delimiter: token,
        stripTabs: kind === "heredoc_strip",
      });
      return;
    }
    if (kind === "stderr") {
      if (token === "&1" || token === "/dev/null") {
        currentStage.suppressStderr = true;
      } else {
        currentStage.suppressStderr = true;
      }
      return;
    }
    if (kind === "both") {
      currentStage.suppressStderr = true;
      if (token === "/dev/null") {
        currentStage.discardStdout = true;
      } else {
        currentStage.stdoutFile = { path: token, append: false };
      }
      return;
    }
    if (kind === "stdout" || kind === "stdout_append") {
      if (token === "/dev/null") {
        currentStage.discardStdout = true;
      } else {
        currentStage.stdoutFile = { path: token, append: kind === "stdout_append" };
      }
      return;
    }
    if (kind === "stdin") {
      currentStage.stdinFile = token;
    }
  };

  const pushToken = () => {
    if (hasToken) {
      applyToken(current);
      current = "";
      hasToken = false;
    }
  };

  const hasStageContent = (stage: ParsedStage) =>
    stage.tokens.length > 0 || Boolean(stage.stdoutFile || stage.stdinFile || stage.heredocStdin !== undefined);

  const pushStage = () => {
    pushToken();
    if (pendingRedirect) {
      throw new Error("重定向操作符缺少目标文件");
    }
    if (hasStageContent(currentStage)) {
      currentStages.push(currentStage);
      currentStage = { tokens: [] };
    }
  };

  const pushStatement = (nextOp?: "and" | "or" | "seq") => {
    pushStage();
    if (currentStages.length) {
      statements.push({ stages: currentStages, nextOp });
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

    if (ch === "\n") {
      pushToken();
      if (pendingHeredocs.length) {
        let cursor = i + 1;
        while (pendingHeredocs.length) {
          const hd = pendingHeredocs.shift()!;
          const bodyLines: string[] = [];
          let found = false;
          while (cursor <= command.length) {
            const nl = command.indexOf("\n", cursor);
            const rawLine = nl === -1 ? command.slice(cursor) : command.slice(cursor, nl);
            const cleanLine = rawLine.replace(/\r$/, "");
            const compareLine = hd.stripTabs ? cleanLine.replace(/^\t+/, "") : cleanLine;
            cursor = nl === -1 ? command.length + 1 : nl + 1;
            if (compareLine === hd.delimiter) {
              found = true;
              break;
            }
            bodyLines.push(hd.stripTabs ? cleanLine.replace(/^\t+/, "") : cleanLine);
          }
          if (!found) {
            throw new Error(`Heredoc 缺少结束标记 ${hd.delimiter}`);
          }
          hd.stage.heredocStdin = bodyLines.length ? `${bodyLines.join("\n")}\n` : "";
        }
        i = cursor - 1;
        pushStatement("seq");
        continue;
      }
      pushStatement("seq");
      continue;
    }

    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }

    if (ch === "`" || (ch === "$" && next === "(")) {
      throw new Error("受控沙箱禁止命令替换（`...` 或 $(...)）");
    }

    if (ch === ">") {
      // Handle fd-prefixed redirects like 2>/dev/null, 2>&1, 1>file, &>file
      let fdPrefix: string | null = null;
      if (hasToken && (current === "1" || current === "2")) {
        fdPrefix = current;
        current = "";
        hasToken = false;
      } else {
        pushToken();
      }

      if (fdPrefix === "2") {
        if (next === "&" && command[i + 2] === "1") {
          currentStage.suppressStderr = true;
          i += 2;
          continue;
        }
        if (next === ">") {
          i += 1;
        }
        pendingRedirect = "stderr";
        continue;
      }

      if (next === ">") {
        pendingRedirect = "stdout_append";
        i += 1;
      } else {
        pendingRedirect = "stdout";
      }
      continue;
    }

    if (ch === "<") {
      pushToken();
      if (next === "<") {
        if (command[i + 2] === "-") {
          pendingRedirect = "heredoc_strip";
          i += 2;
        } else {
          pendingRedirect = "heredoc";
          i += 1;
        }
        continue;
      }
      pendingRedirect = "stdin";
      continue;
    }

    if (ch === "|") {
      if (next === "|") {
        pushStatement("or");
        i += 1;
        continue;
      }
      pushStage();
      continue;
    }

    if (ch === "&") {
      if (next === "&") {
        pushStatement("and");
        i += 1;
        continue;
      }
      if (next === ">") {
        pushToken();
        pendingRedirect = "both";
        i += 1;
        continue;
      }
      throw new Error("受控沙箱禁止后台执行符（&）");
    }

    if (ch === ";") {
      pushStatement("seq");
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (quote) {
    throw new Error(`命令引号未闭合（缺少 ${quote}）`);
  }
  if (pendingHeredocs.length) {
    throw new Error(`Heredoc 缺少结束标记 ${pendingHeredocs[0].delimiter}`);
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
    case "true":
      return "";
    case "false":
      throw new Error("命令返回非零状态");
    case "cd": {
      const target = (args[0] ?? ".").trim();
      if (!target || target === "." || target === "./" || target === "/workspace" || target === "~") {
        return "";
      }
      throw new Error("工作目录固定为工作区根目录，请直接使用相对路径访问文件");
    }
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

function isSecurityBoundaryError(error: Error): boolean {
  const msg = error.message;
  return (
    msg.includes("路径越界") ||
    msg.includes("仅允许写入") ||
    msg.includes("仅允许使用工作区内的相对路径") ||
    msg.includes("禁止") ||
    msg.includes("无权")
  );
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
