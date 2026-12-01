import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { AgentTool } from "../kernel/pi-loader";
import { WorkspacePathGuard } from "../workspace/workspace-guard";

export function createWriteTool(guard: WorkspacePathGuard): AgentTool {
  return {
    name: "write",
    label: "写入文件",
    description:
      "在可写目录（reports/ 或 scratch/）创建新文件或覆写完整内容。自动创建父目录。用于起草新报告（如 reports/draft.md）或临时分析笔记。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "目标相对路径，必须位于 reports/ 或 scratch/ 下" },
        content: { type: "string", description: "要写入的完整 UTF-8 文本内容" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    execute: async (_toolCallId, rawParams) => {
      const params = rawParams as { path: string; content: string };
      const { absPath, relPath } = await guard.resolveWritePath(params.path);
      const byteLength = Buffer.byteLength(params.content, "utf8");
      await guard.assertWriteQuota(absPath, byteLength);
      await fs.mkdir(path.dirname(absPath), { recursive: true });
      await fs.writeFile(absPath, params.content, "utf8");
      const lines = params.content ? params.content.split(/\r?\n/).length : 0;

      return {
        content: [
          {
            type: "text",
            text: `已写入 ${relPath}（共 ${lines} 行，${byteLength} 字节）。`,
          },
        ],
        details: {
          path: relPath,
          lines,
          bytes: byteLength,
        },
      };
    },
  };
}
