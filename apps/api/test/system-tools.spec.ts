import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PostgresService } from "../src/data/postgres.service";
import { ReportsService } from "../src/reports/reports.service";
import { createBashTool } from "../src/agent/tools/bash.tool";
import { createEditTool } from "../src/agent/tools/edit.tool";
import { createGrepTool } from "../src/agent/tools/grep.tool";
import { createLsTool } from "../src/agent/tools/ls.tool";
import { createReadTool } from "../src/agent/tools/read.tool";
import { createWriteTool } from "../src/agent/tools/write.tool";
import { IntelBridgeRunContext, IntelBridgeService } from "../src/agent/workspace/intel-bridge.service";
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

  it("executes intel + jq/sort/uniq/wc pipelines safely in L3 restricted mode and blocks unsafe commands", async () => {
    const jsonl = [
      JSON.stringify({ id: "d1", source_name: "芯片观察", title: "晶圆涨价" }),
      JSON.stringify({ id: "d2", source_name: "新能源前线", title: "锂价回升" }),
      JSON.stringify({ id: "d3", source_name: "芯片观察", title: "封装扩产" }),
    ].join("\n");
    await fs.writeFile(path.join(workspaceDir, "articles", "index.jsonl"), `${jsonl}\n`, "utf8");

    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "grp-1", name: "半导体", description: "", color: "#0f6e5d", source_count: 2 }],
      }),
    } as unknown as PostgresService;
    const bridge = new IntelBridgeService(db, {} as ReportsService);
    const runContext: IntelBridgeRunContext = {
      tenantId: "tnt_alpha",
      userId: "usr_1",
      canWriteReports: true,
      workspaceDir,
      guard,
    };

    const bashTool = createBashTool({ bridge, runContext, sandboxMode: "restricted" });

    // Intel subcommand works directly
    const groupsRes = await bashTool.execute("b1", { command: "intel groups" });
    const groupsText = groupsRes.content[0].type === "text" ? groupsRes.content[0].text : "";
    expect(groupsText).toContain("半导体");
    expect((groupsRes.details as { intelSummary?: string }).intelSummary).toBe("找到 1 个分组");

    // Pipeline analytics works across articles/index.jsonl
    const statsRes = await bashTool.execute("b2", {
      command: "cat articles/index.jsonl | jq -r .source_name | sort | uniq -c | sort -rn",
    });
    const statsText = statsRes.content[0].type === "text" ? statsRes.content[0].text : "";
    expect(statsText).toContain("2 芯片观察");
    expect(statsText).toContain("1 新能源前线");

    // Safe I/O redirections: >, >>, <, <<'EOF', 2>/dev/null, 2>&1, ||, cd /workspace
    await bashTool.execute("b2_redir_write", {
      command: "cd /workspace && cat articles/index.jsonl | jq -r .source_name | sort | uniq -c > scratch/stats.txt",
    });
    await bashTool.execute("b2_redir_append", {
      command: "echo total-done >> scratch/stats.txt",
    });
    const statsFromFile = await bashTool.execute("b2_redir_in", {
      command: "wc -l < scratch/stats.txt",
    });
    expect(statsFromFile.content[0].type === "text" ? statsFromFile.content[0].text : "").toBe("3");

    await bashTool.execute("b2_heredoc", {
      command: "cat <<'EOF' > reports/draft.md\n# 日报标题\n正文第一行\nEOF",
    });
    const draftBody = await fs.readFile(path.join(workspaceDir, "reports", "draft.md"), "utf8");
    expect(draftBody).toContain("# 日报标题\n正文第一行");

    const fallbackRes = await bashTool.execute("b2_fallback", {
      command: "ls nonexistent_dir 2>/dev/null || echo fallback-ok",
    });
    expect(fallbackRes.content[0].type === "text" ? fallbackRes.content[0].text : "").toBe("fallback-ok");

    const stderrMerge = await bashTool.execute("b2_2to1", {
      command: "ls articles 2>&1 | head -n 5",
    });
    expect(stderrMerge.content[0].type === "text" ? stderrMerge.content[0].text : "").toContain("index.jsonl");

    // Dangerous commands, shell expansion, read-only/outside redirections, and traversal are still blocked
    await expect(bashTool.execute("b3", { command: "rm -rf /" })).rejects.toThrow("不支持命令");
    await expect(bashTool.execute("b4", { command: "env" })).rejects.toThrow("不支持命令");
    await expect(bashTool.execute("b5", { command: "echo $(whoami)" })).rejects.toThrow("禁止命令替换");
    await expect(bashTool.execute("b6", { command: "echo x > articles/index.jsonl" })).rejects.toThrow("仅允许写入 reports/ 或 scratch/");
    await expect(bashTool.execute("b6b", { command: "echo x > ../escape.txt 2>/dev/null" })).rejects.toThrow("路径越界");
    await expect(bashTool.execute("b6c", { command: "wc -l < /etc/passwd" })).rejects.toThrow("相对路径");
    await expect(bashTool.execute("b7", { command: "cat ../../../etc/passwd" })).rejects.toThrow("路径越界");
  });

  it("runs standard POSIX commands (sed/awk/redirects) in default auto/basic mode while stripping host secrets", async () => {
    const prevDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgresql://secret:password@db:5432/prod";
    try {
      await fs.writeFile(path.join(workspaceDir, "articles", "sample.txt"), "line1 foo\nline2 bar\n", "utf8");
      const db = {
        query: jest.fn().mockResolvedValue({
          rowCount: 1,
          rows: [{ id: "grp-9", name: "宏微观", description: "", color: "#16a085", source_count: 1 }],
        }),
      } as unknown as PostgresService;
      const bridge = new IntelBridgeService(db, {} as ReportsService);
      const runContext: IntelBridgeRunContext = {
        tenantId: "tnt_alpha",
        userId: "usr_1",
        canWriteReports: true,
        workspaceDir,
        guard,
      };
      const bashTool = createBashTool({ bridge, runContext });

      const sedRes = await bashTool.execute("s0", {
        command: "sed -n '1,2p' articles/sample.txt | awk '{print $2}'",
      });
      const sedText = sedRes.content[0].type === "text" ? sedRes.content[0].text : "";
      expect(sedText).toBe("foo\nbar");

      const envCheck = await bashTool.execute("s1", { command: 'printf "%s" "${DATABASE_URL:-EMPTY}"' });
      const envText = envCheck.content[0].type === "text" ? envCheck.content[0].text : "";
      expect(envText).toBe("EMPTY");

      const cliRes = await bashTool.execute("s2", { command: "intel groups" });
      const cliText = cliRes.content[0].type === "text" ? cliRes.content[0].text : "";
      expect(cliText).toContain("宏微观");
      expect((cliRes.details as { intelSummary?: string }).intelSummary).toBe("找到 1 个分组");
    } finally {
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
    }
  });
});
