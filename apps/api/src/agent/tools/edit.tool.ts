import * as fs from "node:fs/promises";
import type { AgentTool } from "../kernel/pi-loader";
import { WorkspacePathGuard } from "../workspace/workspace-guard";

export function createEditTool(guard: WorkspacePathGuard): AgentTool {
  return {
    name: "edit",
    label: "局部编辑",
    description:
      "对 reports/ 或 scratch/ 下的已有文件执行精准局部文本替换（oldText -> newText）。oldText 必须在文件中精确且唯一匹配。修改已有报告时优先使用本工具，避免整篇重写。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "目标相对路径（位于 reports/ 或 scratch/ 下）" },
        oldText: { type: "string", description: "文件中待替换的原始精确片段（必须唯一匹配）" },
        newText: { type: "string", description: "替换后的新内容（允许为空字符串以删除该片段）" },
      },
      required: ["path", "oldText", "newText"],
      additionalProperties: false,
    },
    execute: async (_toolCallId, rawParams) => {
      const params = rawParams as { path: string; oldText: string; newText: string };
      if (!params.oldText) {
        throw new Error("oldText 不能为空；若要新建文件请改用 write 工具");
      }

      const { absPath, relPath } = await guard.resolveWritePath(params.path);
      let existing: string;
      try {
        existing = await fs.readFile(absPath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new Error(`文件不存在：${relPath}，请先使用 intel reports pull 或 write 创建文件`);
        }
        throw error;
      }

      const useCrlf = existing.includes("\r\n");
      const normalizedContent = existing.replace(/\r\n/g, "\n");
      const normalizedOld = params.oldText.replace(/\r\n/g, "\n");
      const normalizedNew = params.newText.replace(/\r\n/g, "\n");

      const occurrences = countOccurrences(normalizedContent, normalizedOld);
      if (occurrences === 0) {
        throw new Error(
          `在 ${relPath} 中未找到完全匹配的 oldText，请先使用 read("${relPath}") 核对原文（含空行与标点）。`,
        );
      }
      if (occurrences > 1) {
        throw new Error(
          `oldText 在 ${relPath} 中匹配到 ${occurrences} 处，无法唯一确定替换位置；请补充前后文行后重试。`,
        );
      }

      const matchIndex = normalizedContent.indexOf(normalizedOld);
      const nextNormalized =
        normalizedContent.slice(0, matchIndex) +
        normalizedNew +
        normalizedContent.slice(matchIndex + normalizedOld.length);

      const finalContent = useCrlf ? nextNormalized.replace(/\n/g, "\r\n") : nextNormalized;
      const byteLength = Buffer.byteLength(finalContent, "utf8");
      await guard.assertWriteQuota(absPath, byteLength);
      await fs.writeFile(absPath, finalContent, "utf8");

      const startLine = normalizedContent.slice(0, matchIndex).split("\n").length;
      const oldLines = normalizedOld.split("\n");
      const newLines = normalizedNew ? normalizedNew.split("\n") : [];
      const diffPreview = buildCompactDiff(startLine, oldLines, newLines);

      return {
        content: [
          {
            type: "text",
            text: `已局部更新 ${relPath}（第 ${startLine} 行附近，-${oldLines.length} / +${newLines.length} 行）：\n${diffPreview}`,
          },
        ],
        details: {
          path: relPath,
          startLine,
          removedLines: oldLines.length,
          addedLines: newLines.length,
          bytes: byteLength,
        },
      };
    },
  };
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx < 0) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

function buildCompactDiff(startLine: number, oldLines: string[], newLines: string[]): string {
  const preview: string[] = [`@@ -${startLine},${oldLines.length} +${startLine},${newLines.length} @@`];
  const maxLinesPerSide = 20;
  for (const line of oldLines.slice(0, maxLinesPerSide)) {
    preview.push(`- ${line}`);
  }
  if (oldLines.length > maxLinesPerSide) {
    preview.push(`- ... (${oldLines.length - maxLinesPerSide} 行已省略)`);
  }
  for (const line of newLines.slice(0, maxLinesPerSide)) {
    preview.push(`+ ${line}`);
  }
  if (newLines.length > maxLinesPerSide) {
    preview.push(`+ ... (${newLines.length - maxLinesPerSide} 行已省略)`);
  }
  return preview.join("\n");
}
