import { PostgresService } from "../src/data/postgres.service";
import { DocumentsService } from "../src/documents/documents.service";
import { DeliveryService } from "../src/reports/delivery.service";
import { LlmService } from "../src/reports/llm.service";
import { ReportsScheduler } from "../src/reports/reports.scheduler";
import { ReportsService } from "../src/reports/reports.service";
import { SettingsService } from "../src/settings/settings.service";

const TENANT_A = "tnt_alpha";

describe("monthly reports", () => {
  const originalSchedulerEnabled = process.env.REPORT_SCHEDULER_ENABLED;

  beforeEach(() => {
    jest.useFakeTimers();
    delete process.env.REPORT_SCHEDULER_ENABLED;
  });

  afterEach(() => {
    if (originalSchedulerEnabled === undefined) delete process.env.REPORT_SCHEDULER_ENABLED;
    else process.env.REPORT_SCHEDULER_ENABLED = originalSchedulerEnabled;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("generates a manual monthly report scoped to the tenant", async () => {
    jest.setSystemTime(new Date("2026-08-21T02:30:00.000Z"));
    const dbQuery = jest.fn(async (sql: string, _params: unknown[] = []) => {
      if (sql.includes("SELECT r.*")) {
        return { rowCount: 1, rows: [{ id: "report-1", tenant_id: TENANT_A, report_type: "monthly", status: "generated" }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = { query: dbQuery } as unknown as PostgresService;
    const documents = {
      listForReport: jest.fn().mockResolvedValue([{
        title: "月度行业动态",
        source_name: "测试来源",
        published_at: "2026-08-20T01:00:00.000Z",
        canonical_url: "https://example.com/monthly",
        content_markdown: "本月市场出现新变化。",
      }]),
    } as unknown as DocumentsService;
    const llm = {
      complete: jest.fn().mockResolvedValue({
        content: "# 2026年08月 市场情报月报：核心动态\n\n## 核心摘要\n本月市场出现新变化。",
        model: "test-model",
      }),
    } as unknown as LlmService;
    const settings = {
      get: jest.fn().mockResolvedValue({ maxDocuments: 40 }),
    } as unknown as SettingsService;
    const service = new ReportsService(
      db,
      documents,
      llm,
      { deliver: jest.fn() } as unknown as DeliveryService,
      settings,
    );

    await service.generateManual(TENANT_A, { reportType: "monthly" }, "usr_1");

    expect(documents.listForReport).toHaveBeenCalledWith(
      TENANT_A,
      "2026-07-31T16:00:00.000Z",
      [],
      40,
      "2026-08-21T02:30:00.000Z",
    );
    expect(llm.complete).toHaveBeenCalledWith(
      expect.stringContaining("形成月报"),
      expect.stringContaining("统计周期：2026-08-01T00:00:00.000+08:00"),
    );
    const insertCall = dbQuery.mock.calls.find(([sql]) => sql.includes("INSERT INTO reports"));
    expect(insertCall?.[1]).toEqual(expect.arrayContaining([
      TENANT_A,
      "monthly",
      "2026年08月 市场情报月报：核心动态",
      "# 2026年08月 市场情报月报：核心动态\n\n## 核心摘要\n本月市场出现新变化。",
    ]));
  });

  it("runs a day-31 monthly schedule on the last day of a shorter month with schedule tenantId", async () => {
    jest.setSystemTime(new Date("2026-02-28T18:01:00.000Z"));
    const schedule = {
      id: "schedule-1",
      tenant_id: TENANT_A,
      report_type: "monthly",
      group_ids: ["group-1"],
      timezone: "UTC",
      send_time: "18:00",
      week_day: 5,
      month_day: 31,
      channels: ["email"],
      recipients: ["analyst@example.com"],
    };
    const db = {
      query: jest.fn(async (sql: string) => sql.includes("FROM report_schedules")
        ? { rowCount: 1, rows: [schedule] }
        : { rowCount: 1, rows: [] }),
    } as unknown as PostgresService;
    const reports = {
      generate: jest.fn().mockResolvedValue({ id: "report-1" }),
    } as unknown as ReportsService;
    const scheduler = new ReportsScheduler(db, reports);

    await scheduler.tick();

    expect(reports.generate).toHaveBeenCalledWith({
      tenantId: TENANT_A,
      reportType: "monthly",
      periodScope: "current",
      groupIds: ["group-1"],
      scheduleId: "schedule-1",
      periodKey: "monthly:2026-02",
      timezone: "UTC",
      send: true,
      channels: ["email"],
      recipients: ["analyst@example.com"],
    });
  });
});
