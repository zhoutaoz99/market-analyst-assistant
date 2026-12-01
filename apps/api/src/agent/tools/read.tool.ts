import * as fs from "node:fs/promises";
import type { AgentTool } from "../kernel/pi-loader";
import { WorkspacePathGuard } from "../workspace/workspace-guard";

const DEFAULT_READ_LIMIT = 400;
const MAX_READ_LIMIT = 2000;
const MAX_READ_BYTES = 40 * 1024;

export function createReadTool(guard: WorkspacePathGuard): AgentTool {
  return {
    name: "read",
    label: "读取文件",
    description:
      "按相对路径读取工作区内的文件内容（支持 skills/、meta/、articles/、reports/、scratch/ 与 WORKSPACE.md）。返回带行号文本，大文件请配合 offset 和 limit 分页读取。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "工作区内的相对文件路径，如 articles/doc_1.md 或 reports/draft.md" },
        offset: { type: "integer", minimum: 1, description: "起始行号（从 1 开始，默认 1）" },
        limit: { type: "integer", minimum: 1, maximum: MAX_READ_LIMIT, description: "最多读取行数（默认 400，上限 2000）" },
      },
      required: ["path"],
      additionalProperties: false,
    },
    execute: async (_toolCallId, rawParams) => {
      const params = rawParams as { path: string; offset?: number; limit?: number };
      const { absPath, relPath } = await guard.resolveReadPath(params.path);
      const stat = await fs.stat(absPath).catch(() => null);
      if (!stat) {
        throw new Error(`文件不存在：${relPath}`);
      }
      if (stat.isDirectory()) {
        throw new Error(`${relPath} 是目录，请改用 ls 工具浏览目录内容`);
      }

      const raw = await fs.readFile(absPath, "utf8");
      const allLines = raw.split(/\r?\n/);
      const totalLines = allLines.length;
      const startLine = Math.max(1, Math.trunc(params.offset ?? 1));
      const limit = Math.min(Math.max(1, Math.trunc(params.limit ?? DEFAULT_READ_LIMIT)), MAX_READ_LIMIT);

      if (startLine > totalLines) {
        return {
          content: [{ type: "text", text: `文件 ${relPath} 共有 ${totalLines} 行，请求的起始行 offset=${startLine} 超出范围。` }],
          details: { path: relPath, startLine, endLine: totalLines, totalLines, truncated: false },
        };
      }

      const selected: string[] = [];
      let byteCount = 0;
      let truncatedByBytes = false;
      let endLine = startLine - 1;
      const maxIndex = Math.min(totalLines, startLine - 1 + limit);

      for (let i = startLine - 1; i < maxIndex; i += 1) {
        const formatted = `${i + 1}| ${allLines[i]}`;
        const nextBytes = Buffer.byteLength(formatted, "utf8") + 1;
        if (selected.length > 0 && byteCount + nextBytes > MAX_READ_BYTES) {
          truncatedByBytes = true;
          break;
        }
        selected.push(formatted);
        byteCount += nextBytes;
        endLine = i + 1;
      }

      const hasMore = endLine < totalLines;
      const footer = hasMore
        ? `\n\n[已显示 ${relPath} 第 ${startLine}-${endLine} 行，共 ${totalLines} 行${truncatedByBytes ? "（已触发单次字节上限）" : ""}；继续读取请传 offset=${endLine + 1}]`
        : `\n\n[已读取 ${relPath} 第 ${startLine}-${endLine} 行，共 ${totalLines} 行（已到文件末尾）]`;

      return {
        content: [{ type: "text", text: `${selected.join("\n")}${footer}` }],
        details: {
          path: relPath,
          startLine,
          endLine,
          totalLines,
          truncated: hasMore,
        },
      };
    },
  };
}
