import { AgentToolsService } from "../src/agent/agent-tools.service";
import { PostgresService } from "../src/data/postgres.service";
import { ReportsService } from "../src/reports/reports.service";

const SCOPE = { tenantId: "tnt_alpha", userId: "usr_1", canWriteReports: true };

describe("AgentToolsService", () => {
  it("queries articles scoped to tenant by group, source, time range and keyword", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "doc-1", title: "市场动态", source_name: "研究公众号" }],
      }),
    } as unknown as PostgresService;
    const service = new AgentToolsService(db, {} as ReportsService);

    await expect(service.execute("search_articles", {
      groupIds: ["group-1"],
      sourceIds: ["source-1"],
      publishedAfter: "2026-08-01T00:00:00+08:00",
      publishedBefore: "2026-08-21T23:59:59+08:00",
      keyword: "价格",
      limit: 100,
    }, "test-model", SCOPE)).resolves.toMatchObject({ count: 1 });

    const [sql, params] = (db.query as jest.Mock).mock.calls[0];
    expect(sql).toContain("ts.group_id=ANY($2::varchar[])");
    expect(sql).toContain("d.source_id=ANY($3::varchar[])");
    expect(sql).toContain("d.published_at>=$4");
    expect(sql).toContain("d.published_at<=$5");
    expect(sql).toContain("d.title ILIKE $6");
    expect(params).toEqual([
      "tnt_alpha",
      ["group-1"],
      ["source-1"],
      "2026-07-31T16:00:00.000Z",
      "2026-08-21T15:59:59.000Z",
      "%价格%",
      30,
    ]);
  });

  it("saves report edits scoped to tenant through the Agent-only update tool", async () => {
    const reports = {
      updateReport: jest.fn().mockResolvedValue({ id: "report-1", content_markdown: "# 新版本" }),
    } as unknown as ReportsService;
    const service = new AgentToolsService({} as PostgresService, reports);

    await expect(service.execute("update_report", {
      reportId: "report-1",
      contentMarkdown: "# 新版本",
      editInstruction: "压缩摘要",
    }, "test-model", SCOPE)).resolves.toMatchObject({ id: "report-1" });
    expect(reports.updateReport).toHaveBeenCalledWith("tnt_alpha", "report-1", {
      title: undefined,
      contentMarkdown: "# 新版本",
      editInstruction: "压缩摘要",
    }, "agent");
  });

  it("blocks report creation/update when user lacks reports:write permission", async () => {
    const reports = {
      createAgentReport: jest.fn(),
      updateReport: jest.fn(),
    } as unknown as ReportsService;
    const service = new AgentToolsService({} as PostgresService, reports);
    const readOnlyScope = { tenantId: "tnt_alpha", userId: "usr_viewer", canWriteReports: false };

    await expect(
      service.execute("create_report", {
        title: "测试",
        reportType: "daily",
        contentMarkdown: "# 内容",
        documentIds: [],
      }, "test-model", readOnlyScope),
    ).rejects.toThrow("无权创建报告");
    expect(reports.createAgentReport).not.toHaveBeenCalled();
  });
});
