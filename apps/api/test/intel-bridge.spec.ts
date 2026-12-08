import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { PostgresService } from "../src/data/postgres.service";
import { ReportsService } from "../src/reports/reports.service";
import {
  IntelBridgeRunContext,
  IntelBridgeService,
  MAX_UDS_SOCKET_PATH_BYTES,
} from "../src/agent/workspace/intel-bridge.service";
import { WorkspacePathGuard } from "../src/agent/workspace/workspace-guard";
import { WorkspaceService } from "../src/agent/workspace/workspace.service";

describe("IntelBridgeService (multi-tenant domain bridge & UDS IPC)", () => {
  let workspaceDir: string;
  let guard: WorkspacePathGuard;

  beforeEach(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "wec-bridge-test-"));
    await fs.mkdir(path.join(workspaceDir, "meta"), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, "articles"), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, "reports"), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, "scratch"), { recursive: true });
    guard = new WorkspacePathGuard(workspaceDir);
  });

  afterEach(async () => {
    await fs.rm(workspaceDir, { recursive: true, force: true });
  });

  it("queries articles scoped to tenant and materializes articles/<id>.md + index.jsonl", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [
          {
            id: "doc-1",
            title: "锂电价格企稳回升",
            author: "行业研究员",
            canonical_url: "https://mp.weixin.qq.com/s/doc1",
            published_at: "2026-08-15T08:00:00.000Z",
            source_id: "src-1",
            source_name: "新能源观察",
            group_id: "grp-1",
            group_name: "新能源",
            summary: "碳酸锂现货价格连续三周温和回升。",
            content_excerpt: "详细正文内容：碳酸锂现货报 8.2 万元/吨。",
          },
        ],
      }),
    } as unknown as PostgresService;
    const bridge = new IntelBridgeService(db, {} as ReportsService);
    const ctx: IntelBridgeRunContext = {
      tenantId: "tnt_alpha",
      userId: "usr_1",
      canWriteReports: true,
      workspaceDir,
      guard,
    };

    const result = await bridge.runIntelArgv(ctx, [
      "articles",
      "search",
      "--group",
      "grp-1",
      "--source",
      "src-1",
      "--after",
      "2026-08-01T00:00:00+08:00",
      "--before",
      "2026-08-21T23:59:59+08:00",
      "--keyword",
      "价格",
      "--limit",
      "50",
    ]);

    expect("help" in result).toBe(false);
    if (!("help" in result)) {
      expect(result.summary).toBe("找到 1 篇文章");
      expect(result.output).toContain("articles/doc-1.md");
    }

    const [sql, params] = (db.query as jest.Mock).mock.calls[0];
    expect(sql).toContain("ts.group_id=ANY($2::varchar[])");
    expect(sql).toContain("d.source_id=ANY($3::varchar[])");
    expect(sql).toContain("d.published_at>=$4");
    expect(sql).toContain("d.published_at<=$5");
    expect(sql).toContain("d.title ILIKE $6");
    expect(params).toEqual([
      "tnt_alpha",
      ["grp-1"],
      ["src-1"],
      "2026-07-31T16:00:00.000Z",
      "2026-08-21T15:59:59.000Z",
      "%价格%",
      50,
    ]);

    const docMd = await fs.readFile(path.join(workspaceDir, "articles", "doc-1.md"), "utf8");
    expect(docMd).toContain("id: doc-1");
    expect(docMd).toContain("碳酸锂现货报 8.2 万元/吨");

    const indexLines = (await fs.readFile(path.join(workspaceDir, "articles", "index.jsonl"), "utf8"))
      .trim()
      .split("\n");
    expect(indexLines).toHaveLength(1);
    expect(JSON.parse(indexLines[0])).toMatchObject({ id: "doc-1", source_name: "新能源观察" });
  });

  it("pulls report, persists edited draft via reports update, and blocks read-only roles", async () => {
    const reports = {
      getReport: jest.fn().mockResolvedValue({
        id: "rpt-1",
        title: "新能源日报",
        report_type: "daily",
        content_markdown: "# 新能源日报\n\n## 核心摘要\n原摘要内容",
        status: "generated",
      }),
      updateReport: jest.fn().mockResolvedValue({
        id: "rpt-1",
        title: "新能源日报（精简版）",
        report_type: "daily",
      }),
      createAgentReport: jest.fn(),
    } as unknown as ReportsService;

    const savedEvents: Array<{ id: string; title: string; action: string }> = [];
    const bridge = new IntelBridgeService({} as PostgresService, reports);
    const ctx: IntelBridgeRunContext = {
      tenantId: "tnt_alpha",
      userId: "usr_editor",
      canWriteReports: true,
      workspaceDir,
      guard,
      onReportSaved: (info) => savedEvents.push(info),
    };

    await bridge.runIntelArgv(ctx, ["reports", "pull", "rpt-1"]);
    const pulled = await fs.readFile(path.join(workspaceDir, "reports", "rpt-1.md"), "utf8");
    expect(pulled).toContain("原摘要内容");

    await fs.writeFile(
      path.join(workspaceDir, "reports", "rpt-1.md"),
      "# 新能源日报\n\n## 核心摘要\n精简后摘要",
      "utf8",
    );
    await bridge.runIntelArgv(ctx, [
      "reports",
      "update",
      "rpt-1",
      "--file",
      "reports/rpt-1.md",
      "--title",
      "新能源日报（精简版）",
      "--instruction",
      "压缩摘要",
    ]);

    expect(reports.updateReport).toHaveBeenCalledWith(
      "tnt_alpha",
      "rpt-1",
      {
        title: "新能源日报（精简版）",
        contentMarkdown: "# 新能源日报\n\n## 核心摘要\n精简后摘要",
        editInstruction: "压缩摘要",
      },
      "agent",
    );
    expect(savedEvents).toEqual([{ id: "rpt-1", title: "新能源日报（精简版）", action: "update" }]);

    // Creating report without --title derives title from markdown H1 on the backend
    const createdReports = {
      createAgentReport: jest.fn().mockResolvedValue({
        id: "rpt-2",
        title: "无参标题日报",
        report_type: "daily",
        content_markdown: "# 无参标题日报\n\n## 核心摘要\n内容",
        document_count: 1,
        source_count: 1,
      }),
    } as unknown as ReportsService;
    const createBridge = new IntelBridgeService({} as PostgresService, createdReports);
    await fs.writeFile(
      path.join(workspaceDir, "reports", "draft.md"),
      "# 无参标题日报\n\n## 核心摘要\n内容",
      "utf8",
    );
    await createBridge.runIntelArgv(ctx, [
      "reports",
      "create",
      "--file",
      "reports/draft.md",
      "--type",
      "daily",
      "--docs",
      "doc-1",
    ]);
    expect(createdReports.createAgentReport).toHaveBeenCalledWith(
      "tnt_alpha",
      expect.objectContaining({
        reportType: "daily",
        contentMarkdown: "# 无参标题日报\n\n## 核心摘要\n内容",
        documentIds: ["doc-1"],
      }),
    );

    // Read-only viewer cannot create or update reports
    const readOnlyCtx: IntelBridgeRunContext = { ...ctx, canWriteReports: false };
    await expect(
      bridge.runIntelArgv(readOnlyCtx, [
        "reports",
        "create",
        "--file",
        "reports/rpt-1.md",
        "--title",
        "测试",
        "--type",
        "daily",
      ]),
    ).rejects.toThrow("无权创建报告");
    expect(reports.createAgentReport).not.toHaveBeenCalled();
  });

  it("authenticates UDS IPC calls with per-run bearer token and rejects unauthorized requests", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "grp-1", name: "半导体", description: "", color: "#0f6e5d", source_count: 3 }],
      }),
    } as unknown as PostgresService;
    const bridge = new IntelBridgeService(db, {} as ReportsService);
    const handle = await bridge.openRunBridge({
      tenantId: "tnt_alpha",
      userId: "usr_1",
      canWriteReports: true,
      workspaceDir,
      guard,
    });

    try {
      const unauth = await postUds(handle.socketPath!, "wrong-token", { argv: ["groups"] });
      expect(unauth.status).toBe(401);

      const ok = await postUds(handle.socketPath!, handle.token, { argv: ["groups"] });
      expect(ok.status).toBe(200);
      expect(ok.body.ok).toBe(true);
      expect(ok.body.result.summary).toBe("找到 1 个分组");
      expect(handle.getLastResult()).toEqual({ action: "groups", summary: "找到 1 个分组" });
    } finally {
      await handle.close();
    }
  });

  it("authenticates ephemeral HTTP IPC bridge with per-run bearer token (macOS Podman transport)", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "grp-2", name: "人工智能", description: "", color: "#0f6e5d", source_count: 5 }],
      }),
    } as unknown as PostgresService;
    const bridge = new IntelBridgeService(db, {} as ReportsService);
    const handle = await bridge.openRunBridge(
      {
        tenantId: "tnt_alpha",
        userId: "usr_1",
        canWriteReports: true,
        workspaceDir,
        guard,
      },
      {
        transport: "http",
        httpBindHost: "127.0.0.1",
        httpConnectHost: "127.0.0.1",
      },
    );

    try {
      expect(handle.transport).toBe("http");
      expect(handle.bridgeUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/rpc$/);

      const unauth = await fetch(handle.bridgeUrl!, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer wrong" },
        body: JSON.stringify({ argv: ["groups"] }),
      });
      expect(unauth.status).toBe(401);

      const okRes = await fetch(handle.bridgeUrl!, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${handle.token}` },
        body: JSON.stringify({ argv: ["groups"] }),
      });
      expect(okRes.status).toBe(200);
      const body = (await okRes.json()) as { ok: boolean; result: { summary: string } };
      expect(body.ok).toBe(true);
      expect(body.result.summary).toBe("找到 1 个分组");
      expect(handle.getLastResult()).toEqual({ action: "groups", summary: "找到 1 个分组" });
    } finally {
      await handle.close();
    }
  });

  it("keeps UDS bridge paths short for long tenant + report job IDs and rejects paths exceeding sun_path limit", async () => {
    const workspaceService = new WorkspaceService();
    const tenantId = "tnt_b0fba6b2033f474ab3ef7f361319156b";
    const conversationId = "rptjob_rpt_fb6d320cce4943c68d4f1bbed6ae2f23";
    const bridgeDir = workspaceService.getBridgeDir(tenantId, conversationId);

    const db = {
      query: jest.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
    } as unknown as PostgresService;
    const bridge = new IntelBridgeService(db, {} as ReportsService);

    const handle = await bridge.openRunBridge(
      {
        tenantId,
        userId: "usr_1",
        conversationId,
        canWriteReports: false,
        workspaceDir,
        bridgeDir,
        guard,
      },
      { transport: "uds", socketDir: bridgeDir },
    );

    try {
      expect(handle.socketPath).toBeTruthy();
      expect(Buffer.byteLength(handle.socketPath!, "utf8")).toBeLessThanOrEqual(
        MAX_UDS_SOCKET_PATH_BYTES,
      );
      const res = await postUds(handle.socketPath!, handle.token, { argv: ["groups"] });
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
    } finally {
      await handle.close();
      await fs.rm(bridgeDir, { recursive: true, force: true });
    }

    const tooLongDir = path.join(workspaceDir, "a".repeat(100));
    await expect(
      bridge.openRunBridge(
        {
          tenantId,
          userId: "usr_1",
          conversationId,
          canWriteReports: false,
          workspaceDir,
          guard,
        },
        { transport: "uds", socketDir: tooLongDir },
      ),
    ).rejects.toThrow("Unix Domain Socket 路径过长");
  });
});

function postUds(
  socketPath: string,
  token: string,
  payload: unknown,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(payload);
    const req = http.request(
      {
        socketPath,
        path: "/rpc",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(raw),
          Authorization: `Bearer ${token}`,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
          });
        });
      },
    );
    req.on("error", reject);
    req.write(raw);
    req.end();
  });
}
