import * as fs from "node:fs/promises";
import * as path from "node:path";

export const MAX_WORKSPACE_FILE_BYTES = 2 * 1024 * 1024; // 2 MB per file
export const MAX_WORKSPACE_TOTAL_BYTES = 50 * 1024 * 1024; // 50 MB per conversation workspace
export const MAX_WORKSPACE_FILES = 500;

const WRITABLE_TOP_DIRS = new Set(["reports", "scratch"]);

export function sanitizeWorkspaceSegment(raw: string, fallback = "item"): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
  return cleaned || fallback;
}

/**
 * Enforces strict filesystem containment for a single tenant/conversation workspace:
 * - Blocks path traversal (`../`) and symlink escapes via `realpath`.
 * - Enforces read-only protection on `skills/`, `meta/`, `articles/`, and `WORKSPACE.md`.
 * - Enforces per-file and workspace-wide size & file count quotas.
 */
export class WorkspacePathGuard {
  private realRootPromise: Promise<string> | null = null;

  constructor(public readonly rootDir: string) {}

  async getRealRoot(): Promise<string> {
    if (!this.realRootPromise) {
      this.realRootPromise = fs.realpath(this.rootDir);
    }
    return this.realRootPromise;
  }

  /**
   * Resolves a workspace-relative path for read/list/search operations.
   * Empty path or "." resolves to the workspace root.
   */
  async resolveReadPath(inputPath: string): Promise<{ absPath: string; relPath: string }> {
    const normalized = normalizeRelativeInput(inputPath, true);
    const realRoot = await this.getRealRoot();
    const candidate = path.resolve(realRoot, normalized);
    assertWithinRoot(realRoot, candidate);
    const verified = await verifyRealPathWithinRoot(realRoot, candidate);
    return {
      absPath: verified,
      relPath: toPosixRelative(realRoot, verified),
    };
  }

  /**
   * Resolves a workspace-relative path for write/edit operations.
   * Only files inside `reports/` or `scratch/` are writable.
   */
  async resolveWritePath(inputPath: string): Promise<{ absPath: string; relPath: string }> {
    const normalized = normalizeRelativeInput(inputPath, false);
    const realRoot = await this.getRealRoot();
    const candidate = path.resolve(realRoot, normalized);
    assertWithinRoot(realRoot, candidate);

    const relPath = toPosixRelative(realRoot, candidate);
    const topSegment = relPath.split("/")[0];
    if (!topSegment || !WRITABLE_TOP_DIRS.has(topSegment) || relPath === topSegment) {
      throw new Error("仅允许写入 reports/ 或 scratch/ 目录下的文件，禁止修改只读区（skills/、meta/、articles/、WORKSPACE.md）");
    }

    // Verify existing target or nearest existing ancestor does not symlink outside root.
    await verifyRealPathWithinRoot(realRoot, candidate);
    return { absPath: candidate, relPath };
  }

  /**
   * Checks file size limit and total workspace byte/file quotas before writing.
   */
  async assertWriteQuota(targetAbsPath: string, nextByteLength: number): Promise<void> {
    if (nextByteLength > MAX_WORKSPACE_FILE_BYTES) {
      throw new Error(`单文件大小不能超过 ${Math.round(MAX_WORKSPACE_FILE_BYTES / (1024 * 1024))}MB`);
    }
    const realRoot = await this.getRealRoot();
    let existingTargetSize = 0;
    let targetExists = false;
    try {
      const stat = await fs.lstat(targetAbsPath);
      if (stat.isSymbolicLink()) {
        throw new Error("禁止覆盖符号链接文件");
      }
      if (stat.isDirectory()) {
        throw new Error("目标路径是目录，不能作为文件写入");
      }
      existingTargetSize = stat.size;
      targetExists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }

    const stats = await measureWorkspaceUsage(realRoot);
    const projectedBytes = stats.totalBytes - existingTargetSize + nextByteLength;
    const projectedFiles = stats.fileCount + (targetExists ? 0 : 1);
    if (projectedBytes > MAX_WORKSPACE_TOTAL_BYTES) {
      throw new Error(`工作区总容量超出上限（${Math.round(MAX_WORKSPACE_TOTAL_BYTES / (1024 * 1024))}MB），请清理 scratch/ 后重试`);
    }
    if (projectedFiles > MAX_WORKSPACE_FILES) {
      throw new Error(`工作区文件数超出上限（${MAX_WORKSPACE_FILES} 个）`);
    }
  }

  async toRelative(absPath: string): Promise<string> {
    const realRoot = await this.getRealRoot();
    return toPosixRelative(realRoot, absPath);
  }
}

function normalizeRelativeInput(raw: string, allowRoot: boolean): string {
  if (typeof raw !== "string") {
    throw new Error("路径必须是字符串");
  }
  if (raw.includes("\0")) {
    throw new Error("路径包含非法空字符");
  }
  const trimmed = raw.trim().replace(/\\/g, "/");
  if (!trimmed || trimmed === "." || trimmed === "./") {
    if (allowRoot) return ".";
    throw new Error("文件路径不能为空");
  }
  if (trimmed.startsWith("/") || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error("仅允许使用工作区内的相对路径（如 reports/draft.md 或 articles/index.jsonl）");
  }
  return trimmed;
}

function assertWithinRoot(realRoot: string, candidate: string): void {
  const relative = path.relative(realRoot, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("路径越界：禁止访问工作区之外的文件");
  }
}

async function verifyRealPathWithinRoot(realRoot: string, candidate: string): Promise<string> {
  // Walk up until we find an existing path segment, resolve its realpath, and confirm containment.
  const suffixSegments: string[] = [];
  let probe = candidate;
  while (true) {
    try {
      const stat = await fs.lstat(probe);
      if (stat.isSymbolicLink()) {
        const resolved = await fs.realpath(probe);
        assertWithinRoot(realRoot, resolved);
        const full = path.join(resolved, ...suffixSegments.reverse());
        assertWithinRoot(realRoot, full);
        return full;
      }
      const resolved = await fs.realpath(probe);
      assertWithinRoot(realRoot, resolved);
      const full = path.join(resolved, ...suffixSegments.reverse());
      assertWithinRoot(realRoot, full);
      return full;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      const parent = path.dirname(probe);
      if (parent === probe) {
        throw new Error("无法解析目标路径");
      }
      suffixSegments.push(path.basename(probe));
      probe = parent;
    }
  }
}

function toPosixRelative(realRoot: string, target: string): string {
  const rel = path.relative(realRoot, target).split(path.sep).join("/");
  return rel || ".";
}

async function measureWorkspaceUsage(dir: string): Promise<{ totalBytes: number; fileCount: number }> {
  let totalBytes = 0;
  let fileCount = 0;
  const stack: string[] = [dir];
  while (stack.length) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        fileCount += 1;
        try {
          const stat = await fs.stat(full);
          totalBytes += stat.size;
        } catch {
          // ignore race
        }
      }
    }
  }
  return { totalBytes, fileCount };
}
