import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createBashTool } from "../src/agent/tools/bash.tool";
import { ContainerSandboxService } from "../src/agent/tools/container-sandbox.service";
import { createEditTool } from "../src/agent/tools/edit.tool";
import { createGrepTool } from "../src/agent/tools/grep.tool";
import { createLsTool } from "../src/agent/tools/ls.tool";
import { createReadTool } from "../src/agent/tools/read.tool";
import { createWriteTool } from "../src/agent/tools/write.tool";
import { IntelBridgeRunContext } from "../src/agent/workspace/intel-bridge.service";
import { WorkspacePathGuard } from "../src/agent/workspace/workspace-guard";

describe("Pi System Tools (read / write / edit / grep / ls / bash)", () => {
  let workspaceDir: string;
  let guard: WorkspacePathGuard;

  beforeEach(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "wec-tools-test-"));
    await fs.mkdir(path.join(workspaceDir, "articles"), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, "reports"), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, "scratch"), { recursive: true });
    guard = new WorkspacePathGuard(workspaceDir);
  });

  afterEach(async () => {
    await fs.rm(workspaceDir, { recursive: true, force: true });
  });

  it("supports write -> read (paginated) -> edit (targeted diff) -> grep -> ls", async () => {
    const writeTool = createWriteTool(guard);
    const readTool = createReadTool(guard);
    const editTool = createEditTool(guard);
    const grepTool = createGrepTool(guard);
    const lsTool = createLsTool(guard);

    await writeTool.execute("c1", {
      path: "reports/draft.md",
      content: "# 日报\n\n## 核心摘要\n- 第一条原内容\n- 第二条原内容\n\n## 风险\n暂无",
    });

    const readRes = await readTool.execute("c2", { path: "reports/draft.md", offset: 3, limit: 3 });
    const readText = readRes.content[0].type === "text" ? readRes.content[0].text : "";
    expect(readText).toContain("3| ## 核心摘要");
    expect(readText).toContain("5| - 第二条原内容");
    expect(readText).toContain("offset=6");

    const editRes = await editTool.execute("c3", {
      path: "reports/draft.md",
      oldText: "- 第一条原内容",
      newText: "- 第一条精简结论（附来源）",
    });
    const editText = editRes.content[0].type === "text" ? editRes.content[0].text : "";
    expect(editText).toContain("- - 第一条原内容");
    expect(editText).toContain("+ - 第一条精简结论（附来源）");

    // Non-matching edit returns clear error
    await expect(
      editTool.execute("c4", { path: "reports/draft.md", oldText: "不存在的段落", newText: "x" }),
    ).rejects.toThrow("未找到完全匹配的 oldText");

    const grepRes = await grepTool.execute("c5", { pattern: "精简结论", path: "reports" });
    const grepText = grepRes.content[0].type === "text" ? grepRes.content[0].text : "";
    expect(grepText).toContain("reports/draft.md:4:");

    const lsRes = await lsTool.execute("c6", { path: "reports" });
    const lsText = lsRes.content[0].type === "text" ? lsRes.content[0].text : "";
    expect(lsText).toContain("draft.md");
  });

  it("delegates bash commands exclusively to ContainerSandboxService with timeout clamping, truncation, and error handling", async () => {
    const runContext: IntelBridgeRunContext = {
      tenantId: "tnt_alpha",
      userId: "usr_1",
      conversationId: "chat_1",
      canWriteReports: true,
      workspaceDir,
      guard,
    };

    const execCommand = jest.fn();
    const containerSandbox = { execCommand } as unknown as ContainerSandboxService;
    const bashTool = createBashTool({ runContext, containerSandbox });

    // 1. Standard command & intel metadata forwarding
    execCommand.mockResolvedValueOnce({
      stdout: "共找到 1 个分组：半导体\n",
      stderr: "",
      exitCode: 0,
      runtime: "docker",
      intelAction: "groups",
      intelSummary: "找到 1 个分组",
    });

    const okRes = await bashTool.execute("b1", { command: "intel groups", timeoutSec: 999 });
    expect(execCommand).toHaveBeenCalledWith(
      runContext,
      "intel groups",
      expect.objectContaining({ timeoutMs: 300_000 }),
    );
    expect(okRes.content[0].type === "text" ? okRes.content[0].text : "").toContain("半导体");
    expect(okRes.details).toEqual(
      expect.objectContaining({
        sandboxMode: "container",
        runtime: "docker",
        exitCode: 0,
        truncated: false,
        intelAction: "groups",
        intelSummary: "找到 1 个分组",
      }),
    );

    // 2. Output > 32KB is truncated
    execCommand.mockResolvedValueOnce({
      stdout: "x".repeat(40_000),
      stderr: "",
      exitCode: 0,
      runtime: "podman",
    });
    const truncRes = await bashTool.execute("b2", { command: "cat huge.txt" });
    expect((truncRes.details as { truncated: boolean }).truncated).toBe(true);
    expect(truncRes.content[0].type === "text" ? truncRes.content[0].text : "").toContain("输出已截断");

    // 3. Non-zero exit code rejects with exit code & stderr
    execCommand.mockResolvedValueOnce({
      stdout: "",
      stderr: "permission denied",
      exitCode: 126,
      runtime: "docker",
    });
    await expect(bashTool.execute("b3", { command: "touch /etc/evil" })).rejects.toThrow("命令退出码 126");

    // 4. Pre-aborted signal rejects before hitting container runtime
    const ac = new AbortController();
    ac.abort();
    await expect(bashTool.execute("b4", { command: "sleep 10" }, ac.signal)).rejects.toThrow("命令执行已中止");
    expect(execCommand).toHaveBeenCalledTimes(3);
  });
});
