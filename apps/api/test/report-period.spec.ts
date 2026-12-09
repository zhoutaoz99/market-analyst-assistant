import { DateTime } from "luxon";
import { buildReportAgentPrompts } from "../src/agent/prompts/report-agent.prompts";
import { ReportAgentService } from "../src/agent/report-agent.service";
import { PostgresService } from "../src/data/postgres.service";
import { ArticleSummaryService } from "../src/documents/article-summary.service";
import { DocumentsService } from "../src/documents/documents.service";
import { WechatArticleFetcher } from "../src/fetchers/wechat/wechat-article-fetcher";
import { DeliveryService } from "../src/reports/delivery.service";
import { LlmService } from "../src/reports/llm.service";
import {
  formatPeriodScopeLabel,
  formatReportTitleDate,
  formatScheduledPeriodKey,
  inferDefaultPeriodScope,
  resolveReportPeriodWindow,
} from "../src/reports/report-period";
import { ReportsScheduler } from "../src/reports/reports.scheduler";
import { ReportsService } from "../src/reports/reports.service";
import { SettingsService } from "../src/settings/settings.service";

const TENANT_A = "tnt_alpha";

describe("report period scopes and time windows", () => {
  const originalSchedulerEnabled = process.env.REPORT_SCHEDULER_ENABLED;

  beforeEach(() => {
    delete process.env.REPORT_SCHEDULER_ENABLED;
  });

  afterEach(() => {
    if (originalSchedulerEnabled === undefined) delete process.env.REPORT_SCHEDULER_ENABLED;
    else process.env.REPORT_SCHEDULER_ENABLED = originalSchedulerEnabled;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe("inferDefaultPeriodScope", () => {
    it("infers previous for morning daily and period-start schedules, current otherwise", () => {
      expect(inferDefaultPeriodScope({ reportType: "daily", sendTime: "09:00" })).toBe("previous");
      expect(inferDefaultPeriodScope({ reportType: "daily", sendTime: "11:59" })).toBe("previous");
      expect(inferDefaultPeriodScope({ reportType: "daily", sendTime: "12:00" })).toBe("current");
      expect(inferDefaultPeriodScope({ reportType: "daily", sendTime: "18:00" })).toBe("current");

      expect(inferDefaultPeriodScope({ reportType: "weekly", weekDay: 1, sendTime: "09:00" })).toBe("previous");
      expect(inferDefaultPeriodScope({ reportType: "weekly", weekDay: 5, sendTime: "18:00" })).toBe("current");

      expect(inferDefaultPeriodScope({ reportType: "monthly", monthDay: 1, sendTime: "09:00" })).toBe("previous");
      expect(inferDefaultPeriodScope({ reportType: "monthly", monthDay: 31, sendTime: "18:00" })).toBe("current");

      expect(
        inferDefaultPeriodScope({ reportType: "quarterly", quarterMonth: 1, monthDay: 1, sendTime: "09:00" }),
      ).toBe("previous");
      expect(
        inferDefaultPeriodScope({ reportType: "quarterly", quarterMonth: 3, monthDay: 31, sendTime: "18:00" }),
      ).toBe("current");

      expect(
        inferDefaultPeriodScope({ reportType: "yearly", yearMonth: 1, monthDay: 1, sendTime: "09:00" }),
      ).toBe("previous");
      expect(
        inferDefaultPeriodScope({ reportType: "yearly", yearMonth: 12, monthDay: 31, sendTime: "18:00" }),
      ).toBe("current");
    });
  });

  describe("resolveReportPeriodWindow", () => {
    it("resolves previous full day for a 09:00 daily report on 2026-12-09", () => {
      const now = DateTime.fromISO("2026-12-09T09:00:00.000+08:00", { zone: "Asia/Shanghai" });
      const prev = resolveReportPeriodWindow("daily", now, "previous");

      expect(prev.start.toISO()).toBe("2026-12-08T00:00:00.000+08:00");
      expect(prev.end.toISO()).toBe("2026-12-08T23:59:59.999+08:00");
      expect(formatScheduledPeriodKey("daily", prev)).toBe("daily:2026-12-08");
      expect(formatReportTitleDate("daily", prev)).toBe("2026年12月08日");
      expect(formatPeriodScopeLabel("daily", "previous")).toBe("上一完整周期（昨日全天）");

      const curr = resolveReportPeriodWindow("daily", now, "current");
      expect(curr.start.toISO()).toBe("2026-12-09T00:00:00.000+08:00");
      expect(curr.end.toISO()).toBe("2026-12-09T09:00:00.000+08:00");
      expect(formatScheduledPeriodKey("daily", curr)).toBe("daily:2026-12-09");
      expect(formatReportTitleDate("daily", curr)).toBe("2026年12月09日");
    });

    it("resolves previous full week, month, quarter, and year across calendar boundaries", () => {
      // Monday 2026-12-14 -> previous ISO week is Mon 2026-12-07 ~ Sun 2026-12-13 (W50)
      const monday = DateTime.fromISO("2026-12-14T09:00:00.000+08:00", { zone: "Asia/Shanghai" });
      const prevWeek = resolveReportPeriodWindow("weekly", monday, "previous");
      expect(prevWeek.start.toISO()).toBe("2026-12-07T00:00:00.000+08:00");
      expect(prevWeek.end.toISO()).toBe("2026-12-13T23:59:59.999+08:00");
      expect(formatScheduledPeriodKey("weekly", prevWeek)).toBe("weekly:2026-W50");
      expect(formatReportTitleDate("weekly", prevWeek)).toBe("2026年12月13日");

      // March 1 2026 -> previous full month is Feb 1 ~ Feb 28
      const mar1 = DateTime.fromISO("2026-03-01T09:00:00.000+08:00", { zone: "Asia/Shanghai" });
      const prevMonth = resolveReportPeriodWindow("monthly", mar1, "previous");
      expect(prevMonth.start.toISO()).toBe("2026-02-01T00:00:00.000+08:00");
      expect(prevMonth.end.toISO()).toBe("2026-02-28T23:59:59.999+08:00");
      expect(formatScheduledPeriodKey("monthly", prevMonth)).toBe("monthly:2026-02");
      expect(formatReportTitleDate("monthly", prevMonth)).toBe("2026年02月");

      // Jan 1 2027 -> previous full quarter is 2026-Q4, previous full year is 2026
      const jan1 = DateTime.fromISO("2027-01-01T09:00:00.000+08:00", { zone: "Asia/Shanghai" });
      const prevQuarter = resolveReportPeriodWindow("quarterly", jan1, "previous");
      expect(prevQuarter.start.toISO()).toBe("2026-10-01T00:00:00.000+08:00");
      expect(prevQuarter.end.toISO()).toBe("2026-12-31T23:59:59.999+08:00");
      expect(formatScheduledPeriodKey("quarterly", prevQuarter)).toBe("quarterly:2026-Q4");
      expect(formatReportTitleDate("quarterly", prevQuarter)).toBe("2026年第4季度");

      const prevYear = resolveReportPeriodWindow("yearly", jan1, "previous");
      expect(prevYear.start.toISO()).toBe("2026-01-01T00:00:00.000+08:00");
      expect(prevYear.end.toISO()).toBe("2026-12-31T23:59:59.999+08:00");
      expect(formatScheduledPeriodKey("yearly", prevYear)).toBe("yearly:2026");
      expect(formatReportTitleDate("yearly", prevYear)).toBe("2026年");
    });
  });

  it("triggers a 09:00 daily schedule for yesterday's full day periodKey and respects explicit override", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-09T01:00:00.000Z")); // 2026-12-09 09:00:00 Asia/Shanghai
    const schedules = [
      {
        id: "sch_morning_prev",
        tenant_id: TENANT_A,
        report_type: "daily",
        group_ids: ["grp_1"],
        timezone: "Asia/Shanghai",
        send_time: "09:00",
        week_day: 5,
        month_day: 31,
        period_scope: "previous",
        channels: ["wecom"],
        recipients: [],
      },
      {
        id: "sch_morning_legacy_null",
        tenant_id: TENANT_A,
        report_type: "daily",
        group_ids: [],
        timezone: "Asia/Shanghai",
        send_time: "09:00",
        week_day: 5,
        month_day: 31,
        channels: ["email"],
        recipients: ["a@example.com"],
      },
      {
        id: "sch_morning_explicit_current",
        tenant_id: TENANT_A,
        report_type: "daily",
        group_ids: [],
        timezone: "Asia/Shanghai",
        send_time: "09:00",
        week_day: 5,
        month_day: 31,
        period_scope: "current",
        channels: ["webhook"],
        recipients: [],
      },
    ];
    const db = {
      query: jest.fn(async (sql: string) =>
        sql.includes("FROM report_schedules")
          ? { rowCount: schedules.length, rows: schedules }
          : { rowCount: 1, rows: [] },
      ),
    } as unknown as PostgresService;
    const reports = {
      generate: jest.fn().mockResolvedValue({ id: "rpt_1" }),
    } as unknown as ReportsService;

    const scheduler = new ReportsScheduler(db, reports);
    await scheduler.tick();

    expect(reports.generate).toHaveBeenCalledTimes(3);
    expect(reports.generate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        scheduleId: "sch_morning_prev",
        reportType: "daily",
        periodScope: "previous",
        periodKey: "daily:2026-12-08",
      }),
    );
    expect(reports.generate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        scheduleId: "sch_morning_legacy_null",
        reportType: "daily",
        periodScope: "previous",
        periodKey: "daily:2026-12-08",
      }),
    );
    expect(reports.generate).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        scheduleId: "sch_morning_explicit_current",
        reportType: "daily",
        periodScope: "current",
        periodKey: "daily:2026-12-09",
      }),
    );
  });

  it("queries Dec 8 full day with both lower and upper bounds in LLM and Agent report generation", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-09T01:05:00.000Z")); // 2026-12-09 09:05 Asia/Shanghai

    const dbQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT r.*")) {
        return {
          rowCount: 1,
          rows: [{ id: "rpt_prev", tenant_id: TENANT_A, report_type: "daily", status: "generated" }],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const documents = {
      listForReport: jest.fn().mockResolvedValue([
        {
          title: "12月8日行业动态",
          source_name: "测试源",
          published_at: "2026-12-08T10:00:00.000Z",
          canonical_url: "https://example.com/dec8",
          content_markdown: "昨日市场动态。",
        },
      ]),
    } as unknown as DocumentsService;
    const llm = {
      complete: jest.fn().mockResolvedValue({
        content: "# 2026年12月08日 市场情报日报\n\n## 核心摘要\n昨日市场动态。",
        model: "test-model",
      }),
    } as unknown as LlmService;
    const settings = {
      get: jest.fn().mockResolvedValue({ maxDocuments: 40 }),
    } as unknown as SettingsService;

    // 1. Direct LLM path (manual generation with periodScope: "previous")
    const service = new ReportsService(
      { query: dbQuery } as unknown as PostgresService,
      documents,
      llm,
      { deliver: jest.fn() } as unknown as DeliveryService,
      settings,
    );
    await service.generateManual(TENANT_A, { reportType: "daily", periodScope: "previous" }, "usr_1");

    expect(documents.listForReport).toHaveBeenCalledWith(
      TENANT_A,
      "2026-12-07T16:00:00.000Z",
      [],
      40,
      "2026-12-08T15:59:59.999Z",
    );
    expect(llm.complete).toHaveBeenCalledWith(
      expect.stringContaining("形成日报"),
      expect.stringContaining(
        "建议标题：2026年12月08日 市场情报日报\n统计口径：上一完整周期（昨日全天）\n统计周期：2026-12-08T00:00:00.000+08:00 至 2026-12-08T23:59:59.999+08:00",
      ),
    );

    // 2. Agent path
    const reportAgent = {
      generateReport: jest.fn().mockResolvedValue({
        contentMarkdown: "# 2026年12月08日 市场情报日报\n\n## 核心摘要\n昨日动态。",
        model: "agent-model",
        documentCount: 1,
        sourceCount: 1,
        turns: 2,
      }),
    } as unknown as ReportAgentService;
    const agentReportsService = new ReportsService(
      { query: dbQuery } as unknown as PostgresService,
      documents,
      llm,
      { deliver: jest.fn() } as unknown as DeliveryService,
      settings,
      reportAgent,
    );
    await agentReportsService.generate({
      tenantId: TENANT_A,
      reportType: "daily",
      periodScope: "previous",
      groupIds: [],
      timezone: "Asia/Shanghai",
      async: false,
    });

    expect(reportAgent.generateReport).toHaveBeenCalledWith(
      expect.objectContaining({
        reportType: "daily",
        periodScope: "previous",
        suggestedTitle: "2026年12月08日 市场情报日报",
        startIso: "2026-12-08T00:00:00.000+08:00",
        endIso: "2026-12-08T23:59:59.999+08:00",
        timezone: "Asia/Shanghai",
        currentTimeLabel: "2026-12-09 09:05",
      }),
    );

    // 3. Agent prompt includes both --after and --before plus explicit scope label
    const { userPrompt } = buildReportAgentPrompts({
      reportType: "daily",
      periodScope: "previous",
      suggestedTitle: "2026年12月08日 市场情报日报",
      userReportPrompt: "生成日报",
      startIso: "2026-12-08T00:00:00.000+08:00",
      endIso: "2026-12-08T23:59:59.999+08:00",
      timezone: "Asia/Shanghai",
      currentTimeLabel: "2026-12-09 09:05",
      groupIds: [],
      groupNames: [],
      maxDocuments: 40,
    });
    expect(userPrompt).toContain("统计口径：上一完整周期（昨日全天）");
    expect(userPrompt).toContain(
      "统计区间：2026-12-08T00:00:00.000+08:00 至 2026-12-08T23:59:59.999+08:00（Asia/Shanghai，当前时间 2026-12-09 09:05）",
    );
    expect(userPrompt).toContain(
      "intel articles search --after 2026-12-08T00:00:00.000+08:00 --before 2026-12-08T23:59:59.999+08:00 --limit 40",
    );
  });

  it("persists inferred and explicit periodScope in createSchedule and updateSchedule", async () => {
    const dbQuery = jest.fn().mockResolvedValue({ rowCount: 1, rows: [{ id: "sch_1" }] });
    const settings = {
      getTenantReportPrompts: jest.fn().mockResolvedValue({
        profiles: [
          {
            id: "rpp_daily",
            name: "每日早报",
            reportType: "daily",
            mode: "fulltext",
            fulltext: "日报提示词",
            templateId: null,
            templateValues: {},
            renderedPrompt: "日报提示词",
          },
        ],
      }),
    } as unknown as SettingsService;
    const service = new ReportsService(
      { query: dbQuery } as unknown as PostgresService,
      {} as DocumentsService,
      {} as LlmService,
      {} as DeliveryService,
      settings,
    );

    // Omitting periodScope for a 09:00 daily schedule defaults to "previous"
    await service.createSchedule(
      TENANT_A,
      {
        name: "每日早报",
        reportType: "daily",
        sendTime: "09:00",
        channels: ["wecom"],
        promptId: "rpp_daily",
      },
      "usr_1",
    );
    expect(dbQuery.mock.calls[0]?.[1]?.[12]).toBe("previous");

    // Updating without periodScope preserves existing column
    await service.updateSchedule(TENANT_A, "sch_1", {
      name: "每日早报",
      reportType: "daily",
      sendTime: "09:00",
      channels: ["wecom"],
      enabled: true,
    });
    expect(dbQuery.mock.calls[1]?.[1]?.[18]).toBe(false);
    expect(dbQuery.mock.calls[1]?.[1]?.[19]).toBeNull();

    // Updating with explicit periodScope updates the column
    await service.updateSchedule(TENANT_A, "sch_1", {
      name: "每日早报",
      reportType: "daily",
      sendTime: "09:00",
      periodScope: "current",
      channels: ["wecom"],
      enabled: true,
    });
    expect(dbQuery.mock.calls[2]?.[1]?.[18]).toBe(true);
    expect(dbQuery.mock.calls[2]?.[1]?.[19]).toBe("current");
  });

  it("applies published_at <= upper bound in DocumentsService.listForReport when publishedBefore is supplied", async () => {
    const dbQuery = jest.fn().mockResolvedValue({ rows: [] });
    const docs = new DocumentsService(
      { query: dbQuery } as unknown as PostgresService,
      {} as WechatArticleFetcher,
      {} as ArticleSummaryService,
    );

    await docs.listForReport(
      TENANT_A,
      "2026-12-07T16:00:00.000Z",
      ["grp_1"],
      40,
      "2026-12-08T15:59:59.999Z",
    );
    const [sql, params] = dbQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("AND d.published_at >= $2 AND d.published_at <= $3");
    expect(params).toEqual([
      TENANT_A,
      "2026-12-07T16:00:00.000Z",
      "2026-12-08T15:59:59.999Z",
      ["grp_1"],
      40,
    ]);
  });
});
