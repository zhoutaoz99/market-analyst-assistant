import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { AgentTool } from "../kernel/pi-loader";
import { WorkspacePathGuard } from "../workspace/workspace-guard";

const MAX_GREP_FILE_BYTES = 2 * 1024 * 1024;
const MAX_LINE_DISPLAY_CHARS = 240;

export function createGrepTool(guard: WorkspacePathGuard): AgentTool {
  return {
    name: "grep",
    label: "检索工作区",
    description:
      "在工作区文件或目录中按正则/关键词检索匹配行（默认忽略大小写）。非常适合在 articles/ 中跨文章检索公司、价格、产能或政策关键词。",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "要匹配的正则表达式或关键词" },
        path: { type: "string", description: "限定检索的文件或目录相对路径（默认整个工作区 '.'，如 'articles'）" },
        ignoreCase: { type: "boolean", description: "是否忽略大小写（默认 true）" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "最多返回匹配行数（默认 40）" },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    execute: async (_toolCallId, rawParams, signal) => {
      const params = rawParams as {
        pattern: string;
        path?: string;
        ignoreCase?: boolean;
        limit?: number;
      };
      if (!params.pattern.trim()) {
        throw new Error("pattern 不能为空");
      }
      let regex: RegExp;
      try {
        regex = new RegExp(params.pattern, params.ignoreCase === false ? "" : "i");
      } catch (error) {
        throw new Error(`无效的正则表达式：${error instanceof Error ? error.message : String(error)}`);
      }

      const { absPath, relPath } = await guard.resolveReadPath(params.path ?? ".");
      const limit = Math.min(Math.max(1, Math.trunc(params.limit ?? 40)), 100);
      const files = await collectSearchFiles(absPath, guard, signal);

      const hits: string[] = [];
      const matchedFiles = new Set<string>();
      let truncated = false;

      for (const file of files) {
        if (signal?.aborted) throw new Error("操作已中止");
        let content: string;
        try {
          const stat = await fs.stat(file.absPath);
          if (stat.size > MAX_GREP_FILE_BYTES) continue;
          content = await fs.readFile(file.absPath, "utf8");
        } catch {
          continue;
        }
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          if (regex.test(lines[i])) {
            matchedFiles.add(file.relPath);
            const snippet =
              lines[i].length > MAX_LINE_DISPLAY_CHARS
                ? `${lines[i].slice(0, MAX_LINE_DISPLAY_CHARS)}…`
                : lines[i];
            hits.push(`${file.relPath}:${i + 1}: ${snippet}`);
            if (hits.length >= limit) {
              truncated = true;
              break;
            }
          }
        }
        if (truncated) break;
      }

      const text = hits.length
        ? `${hits.join("\n")}${truncated ? `\n\n[已达到单次上限 ${limit} 条匹配，可缩小 path 或细化 pattern]` : ""}`
        : `在 ${relPath} 中未找到匹配 "${params.pattern}" 的内容。`;

      return {
        content: [{ type: "text", text }],
        details: {
          pattern: params.pattern,
          path: relPath,
          matchCount: hits.length,
          fileCount: matchedFiles.size,
          truncated,
        },
      };
    },
  };
}

async function collectSearchFiles(
  targetAbs: string,
  guard: WorkspacePathGuard,
  signal?: AbortSignal,
): Promise<Array<{ absPath: string; relPath: string }>> {
  const stat = await fs.stat(targetAbs).catch(() => null);
  if (!stat) {
    throw new Error("目标路径不存在");
  }
  if (stat.isFile()) {
    return [{ absPath: targetAbs, relPath: await guard.toRelative(targetAbs) }];
  }
  const collected: Array<{ absPath: string; relPath: string }> = [];
  const stack: string[] = [targetAbs];
  while (stack.length) {
    if (signal?.aborted) break;
    const current = stack.pop()!;
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const child = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(child);
      } else if (entry.isFile()) {
        collected.push({ absPath: child, relPath: await guard.toRelative(child) });
      }
    }
  }
  return collected;
}
