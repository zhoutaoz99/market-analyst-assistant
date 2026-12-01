import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { AgentTool } from "../kernel/pi-loader";
import { WorkspacePathGuard } from "../workspace/workspace-guard";

export function createLsTool(guard: WorkspacePathGuard): AgentTool {
  return {
    name: "ls",
    label: "浏览工作区",
    description: "列出工作区内指定目录的文件与子目录列表（默认查看工作区根目录 '.'）。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "相对目录路径（默认 '.'）" },
      },
      additionalProperties: false,
    },
    execute: async (_toolCallId, rawParams) => {
      const params = rawParams as { path?: string };
      const { absPath, relPath } = await guard.resolveReadPath(params.path ?? ".");
      const stat = await fs.stat(absPath).catch(() => null);
      if (!stat) {
        throw new Error(`路径不存在：${relPath}`);
      }
      if (!stat.isDirectory()) {
        return {
          content: [{ type: "text", text: `[file] ${relPath} (${formatSize(stat.size)})` }],
          details: { path: relPath, entryCount: 1 },
        };
      }

      const entries = await fs.readdir(absPath, { withFileTypes: true });
      entries.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

      const lines = await Promise.all(
        entries.slice(0, 200).map(async (entry) => {
          const full = path.join(absPath, entry.name);
          if (entry.isDirectory()) {
            const sub = await fs.readdir(full).catch(() => []);
            return `[dir]  ${entry.name}/ (${sub.length} 项)`;
          }
          const st = await fs.stat(full).catch(() => null);
          return `[file] ${entry.name} (${formatSize(st?.size ?? 0)})`;
        }),
      );

      const header = `目录 ${relPath}（共 ${entries.length} 项）：`;
      const text = lines.length ? `${header}\n${lines.join("\n")}` : `${header}\n（空目录）`;

      return {
        content: [{ type: "text", text }],
        details: { path: relPath, entryCount: entries.length },
      };
    },
  };
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
