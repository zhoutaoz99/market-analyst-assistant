import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { MAX_WORKSPACE_FILE_BYTES, WorkspacePathGuard } from "../src/agent/workspace/workspace-guard";

describe("WorkspacePathGuard security boundaries", () => {
  let rootDir: string;
  let outsideDir: string;
  let guard: WorkspacePathGuard;

  beforeEach(async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), "wec-guard-test-"));
    rootDir = path.join(tmpBase, "workspace");
    outsideDir = path.join(tmpBase, "outside");
    await fs.mkdir(path.join(rootDir, "reports"), { recursive: true });
    await fs.mkdir(path.join(rootDir, "scratch"), { recursive: true });
    await fs.mkdir(path.join(rootDir, "articles"), { recursive: true });
    await fs.mkdir(path.join(rootDir, "skills"), { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(path.join(outsideDir, "secret.txt"), "SECRET", "utf8");
    await fs.writeFile(path.join(rootDir, "articles", "doc_1.md"), "# Article", "utf8");
    guard = new WorkspacePathGuard(rootDir);
  });

  afterEach(async () => {
    await fs.rm(path.dirname(rootDir), { recursive: true, force: true });
  });

  it("allows reading inside workspace and blocks path traversal or absolute paths", async () => {
    const resolved = await guard.resolveReadPath("articles/doc_1.md");
    expect(resolved.relPath).toBe("articles/doc_1.md");

    await expect(guard.resolveReadPath("../outside/secret.txt")).rejects.toThrow("路径越界");
    await expect(guard.resolveReadPath("/etc/passwd")).rejects.toThrow("相对路径");
    await expect(guard.resolveReadPath("articles/../../outside/secret.txt")).rejects.toThrow("路径越界");
  });

  it("blocks symlink escape on read and write", async () => {
    const linkPath = path.join(rootDir, "reports", "escape.txt");
    await fs.symlink(path.join(outsideDir, "secret.txt"), linkPath);

    await expect(guard.resolveReadPath("reports/escape.txt")).rejects.toThrow("路径越界");
    await expect(guard.resolveWritePath("reports/escape.txt")).rejects.toThrow("路径越界");
  });

  it("restricts writes strictly to reports/ and scratch/", async () => {
    const okDraft = await guard.resolveWritePath("reports/draft.md");
    expect(okDraft.relPath).toBe("reports/draft.md");
    const okScratch = await guard.resolveWritePath("scratch/notes.txt");
    expect(okScratch.relPath).toBe("scratch/notes.txt");

    await expect(guard.resolveWritePath("articles/doc_1.md")).rejects.toThrow("仅允许写入 reports/ 或 scratch/");
    await expect(guard.resolveWritePath("skills/intel-cli/SKILL.md")).rejects.toThrow("仅允许写入 reports/ 或 scratch/");
    await expect(guard.resolveWritePath("meta/groups.json")).rejects.toThrow("仅允许写入 reports/ 或 scratch/");
    await expect(guard.resolveWritePath("WORKSPACE.md")).rejects.toThrow("仅允许写入 reports/ 或 scratch/");
  });

  it("enforces per-file size limit", async () => {
    const target = await guard.resolveWritePath("reports/huge.md");
    await expect(guard.assertWriteQuota(target.absPath, MAX_WORKSPACE_FILE_BYTES + 1)).rejects.toThrow("单文件大小不能超过");
  });
});
