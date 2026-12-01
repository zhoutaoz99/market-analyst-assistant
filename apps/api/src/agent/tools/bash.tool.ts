import type { AgentTool } from "../kernel/pi-loader";
import { IntelBridgeRunContext } from "../workspace/intel-bridge.service";
import { ContainerSandboxService } from "./container-sandbox.service";

const MAX_OUTPUT_CHARS = 32_000;
const DEFAULT_TIMEOUT_SEC = 30;
const MAX_TIMEOUT_SEC = 300;

export interface BashToolDeps {
  runContext: IntelBridgeRunContext;
  containerSandbox: ContainerSandboxService;
}

interface CommandExecutionDetails {
  command: string;
  sandboxMode: "container";
  runtime: string;
  exitCode: number;
  truncated: boolean;
  intelAction?: string;
  intelSummary?: string;
}

export function createBashTool(deps: BashToolDeps): AgentTool {
  return {
    name: "bash",
    label: "执行命令",
    description:
      "在会话隔离容器的工作区根目录执行 Shell 命令。可用于调用 intel 域命令（intel groups / sources / articles search / articles get / reports list / reports pull / reports create / reports update）以及标准文本/数据分析工具（grep / sed / awk / jq / wc / sort / uniq / python3 / node 等）。",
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
          description: "超时秒数（默认 30，上限 300）",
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

      const result = await deps.containerSandbox.execCommand(deps.runContext, command, {
        timeoutMs,
        signal,
        onUpdate,
      });

      const combined = [result.stdout.trimEnd(), result.stderr.trimEnd()].filter(Boolean).join("\n");
      const { text, truncated } = truncateOutput(combined || "（命令执行完成，无输出）");

      if (result.exitCode !== 0) {
        throw new Error(`命令退出码 ${result.exitCode}：\n${text}`);
      }

      const details: CommandExecutionDetails = {
        command,
        sandboxMode: "container",
        runtime: result.runtime,
        exitCode: result.exitCode,
        truncated,
        ...(result.intelAction ? { intelAction: result.intelAction } : {}),
        ...(result.intelSummary ? { intelSummary: result.intelSummary } : {}),
      };
      return {
        content: [{ type: "text" as const, text }],
        details,
      };
    },
  };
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
