import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { WorkspaceService } from "../src/agent/workspace/workspace.service";
import { buildReportAgentPrompts } from "../src/agent/prompts/report-agent.prompts";
import { ReportAgentService } from "../src/agent/report-agent.service";
import { PostgresService } from "../src/data/postgres.service";
import { DocumentsService } from "../src/documents/documents.service";
import { DeliveryService } from "../src/reports/delivery.service";
import { LlmService } from "../src/reports/llm.service";
import { ReportsScheduler } from "../src/reports/reports.scheduler";
import { ReportsService } from "../src/reports/reports.service";
import {
  BUILTIN_REPORT_PROMPT_TEMPLATES,
  DEFAULT_BUILTIN_TEMPLATE_ID,
} from "../src/reports/report-prompt-templates";
import { DEFAULT_REPORT_SYSTEM_PROMPTS } from "../src/reports/reports.types";
import { SettingsService } from "../src/settings/settings.service";

const TENANT_A = "tnt_alpha";

function makeDocumentsMock() {
  return {
    listForReport: jest.fn().mockResolvedValue([
      {
        title: "算力服务器需求高增",
        source_name: "行业观察",
        published_at: "2026-08-21T01:00:00.000Z",
        canonical_url: "https://example.com/ai-server",
        content_markdown: "头部云厂商上调全年 AI 服务器资本开支预期。",
      },
    ]),
  } as unknown as DocumentsService;
}

describe("custom report system prompts", () => {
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

  it("uses tenant workspace custom daily system prompt by default when generating a daily report", async () => {
    const dbQuery = jest.fn(async (sql: string, _params: unknown[] = []) => {
      if (sql.includes("SELECT r.*")) {
        return { rowCount: 1, rows: [{ id: "rpt_1", tenant_id: TENANT_A, report_type: "daily", status: "generated" }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const llm = {
      complete: jest.fn().mockResolvedValue({
        content: "# AI 算力日报\n\n## 核心摘要\n资本开支上行。",
        model: "test-model",
      }),
    } as unknown as LlmService;
    const customDailyPrompt = "你是一名专注半导体与 AI 算力供应链的分析师，重点提炼 GPU、服务器和云厂商 CapEx 变化。";
    const settings = {
      get: jest.fn().mockResolvedValue({ maxDocuments: 40 }),
      getTenantReportPrompts: jest.fn().mockResolvedValue({
        prompts: { daily: customDailyPrompt, weekly: "", monthly: "" },
        defaults: DEFAULT_REPORT_SYSTEM_PROMPTS,
        effective: {
          ...DEFAULT_REPORT_SYSTEM_PROMPTS,
          daily: customDailyPrompt,
        },
        customized: { daily: true, weekly: false, monthly: false },
      }),
    } as unknown as SettingsService;

    const service = new ReportsService(
      { query: dbQuery } as unknown as PostgresService,
      makeDocumentsMock(),
      llm,
      { deliver: jest.fn() } as unknown as DeliveryService,
      settings,
    );

    await service.generateManual(TENANT_A, { reportType: "daily" }, "usr_1");

    expect(settings.getTenantReportPrompts).toHaveBeenCalledWith(TENANT_A);
    expect(llm.complete).toHaveBeenCalledWith(
      `${customDailyPrompt}\n\n报告周期：日报`,
      expect.stringContaining("算力服务器需求高增"),
    );
    const insertCall = dbQuery.mock.calls.find(([sql]) => (sql as string).includes("INSERT INTO reports"));
    expect(insertCall?.[1]).toContain(customDailyPrompt);
    expect(insertCall?.[1]).not.toContain(`${customDailyPrompt}\n\n报告周期：日报`);
  });

  it("prefers ad-hoc systemPrompt over workspace default and optionally persists it as workspace default", async () => {
    const dbQuery = jest.fn(async (sql: string, _params: unknown[] = []) => {
      if (sql.includes("SELECT r.*")) {
        return { rowCount: 1, rows: [{ id: "rpt_2", tenant_id: TENANT_A, report_type: "daily", status: "generated" }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const llm = {
      complete: jest.fn().mockResolvedValue({
        content: "# 锂电价格日报\n\n## 核心摘要\n碳酸锂报价反弹。",
        model: "test-model",
      }),
    } as unknown as LlmService;
    const settings = {
      get: jest.fn().mockResolvedValue({ maxDocuments: 40 }),
      getTenantReportPrompts: jest.fn(),
      updateTenantReportPrompts: jest.fn().mockResolvedValue({
        prompts: { daily: "仅聚焦碳酸锂价格与储能招标动态", weekly: "", monthly: "" },
        defaults: DEFAULT_REPORT_SYSTEM_PROMPTS,
        effective: { ...DEFAULT_REPORT_SYSTEM_PROMPTS, daily: "仅聚焦碳酸锂价格与储能招标动态" },
        customized: { daily: true, weekly: false, monthly: false },
      }),
    } as unknown as SettingsService;

    const service = new ReportsService(
      { query: dbQuery } as unknown as PostgresService,
      makeDocumentsMock(),
      llm,
      { deliver: jest.fn() } as unknown as DeliveryService,
      settings,
    );

    await service.generateManual(
      TENANT_A,
      {
        reportType: "daily",
        systemPrompt: "  仅聚焦碳酸锂价格与储能招标动态  ",
        saveAsDefaultPrompt: true,
      },
      "usr_1",
    );

    expect(settings.updateTenantReportPrompts).toHaveBeenCalledWith(
      TENANT_A,
      { daily: "  仅聚焦碳酸锂价格与储能招标动态  " },
      "usr_1",
    );
    expect(llm.complete).toHaveBeenCalledWith(
      "仅聚焦碳酸锂价格与储能招标动态\n\n报告周期：日报",
      expect.any(String),
    );
  });

  it("supports template promptConfig in manual generation and saves template config as workspace default", async () => {
    const dbQuery = jest.fn(async (sql: string, _params: unknown[] = []) => {
      if (sql.includes("SELECT r.*")) {
        return { rowCount: 1, rows: [{ id: "rpt_tpl", tenant_id: TENANT_A, report_type: "daily", status: "generated" }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const llm = {
      complete: jest.fn().mockResolvedValue({
        content: "# 益生菌日报\n\n## 核心摘要\n行业动态。",
        model: "test-model",
      }),
    } as unknown as LlmService;
    const settings = {
      get: jest.fn().mockResolvedValue({ maxDocuments: 40 }),
      getTenantReportPrompts: jest.fn().mockResolvedValue({
        prompts: { daily: "", weekly: "", monthly: "" },
        defaults: DEFAULT_REPORT_SYSTEM_PROMPTS,
        effective: DEFAULT_REPORT_SYSTEM_PROMPTS,
        customized: { daily: false, weekly: false, monthly: false },
        configs: {
          daily: { mode: "fulltext", fulltext: "", templateId: null, templateValues: {} },
          weekly: { mode: "fulltext", fulltext: "", templateId: null, templateValues: {} },
          monthly: { mode: "fulltext", fulltext: "", templateId: null, templateValues: {} },
        },
        templates: [...BUILTIN_REPORT_PROMPT_TEMPLATES],
      }),
      updateTenantReportPrompts: jest.fn().mockResolvedValue({
        prompts: { daily: "聚焦益生菌行业日报提示词", weekly: "", monthly: "" },
        defaults: DEFAULT_REPORT_SYSTEM_PROMPTS,
        effective: { ...DEFAULT_REPORT_SYSTEM_PROMPTS, daily: "聚焦益生菌行业日报提示词" },
        customized: { daily: true, weekly: false, monthly: false },
      }),
    } as unknown as SettingsService;

    const service = new ReportsService(
      { query: dbQuery } as unknown as PostgresService,
      makeDocumentsMock(),
      llm,
      { deliver: jest.fn() } as unknown as DeliveryService,
      settings,
    );

    await service.generateManual(
      TENANT_A,
      {
        reportType: "daily",
        saveAsDefaultPrompt: true,
        promptConfig: {
          mode: "template",
          templateId: DEFAULT_BUILTIN_TEMPLATE_ID,
          templateValues: { industry: "益生菌" },
        },
      },
      "usr_1",
    );

    expect(settings.updateTenantReportPrompts).toHaveBeenCalledWith(
      TENANT_A,
      {
        configs: {
          daily: {
            mode: "template",
            templateId: DEFAULT_BUILTIN_TEMPLATE_ID,
            templateValues: { industry: "益生菌" },
          },
        },
      },
      "usr_1",
    );
    expect(llm.complete).toHaveBeenCalledWith("聚焦益生菌行业日报提示词", expect.any(String));

    // Ad-hoc template generation without saving default renders template server-side
    await service.generateManual(
      TENANT_A,
      {
        reportType: "daily",
        promptConfig: {
          mode: "template",
          templateId: DEFAULT_BUILTIN_TEMPLATE_ID,
          templateValues: { industry: "合成生物学" },
        },
      },
      "usr_1",
    );
    expect(llm.complete).toHaveBeenLastCalledWith(
      expect.stringContaining("核心侧重行业：合成生物学"),
      expect.any(String),
    );
  });

  it("persists schedule prompt_id, quarter_month, year_month, and system_prompt cleanly", async () => {
    const dbQuery = jest.fn().mockResolvedValue({ rowCount: 1, rows: [{ id: "sch_1" }] });
    const settings = {
      getTenantReportPrompts: jest.fn().mockResolvedValue({
        profiles: [
          {
            id: "rpp_q1",
            name: "益生菌行业季报",
            description: "",
            reportType: "quarterly",
            mode: "template",
            fulltext: "",
            templateId: DEFAULT_BUILTIN_TEMPLATE_ID,
            templateValues: { report_period: "季报", industry: "益生菌" },
            renderedPrompt: "请形成益生菌季报。",
          },
        ],
        templates: [...BUILTIN_REPORT_PROMPT_TEMPLATES],
      }),
    } as unknown as SettingsService;
    const service = new ReportsService(
      { query: dbQuery } as unknown as PostgresService,
      {} as DocumentsService,
      {} as LlmService,
      {} as DeliveryService,
      settings,
    );

    // Creating a schedule without a report scheme should be rejected
    await expect(
      service.createSchedule(
        TENANT_A,
        {
          name: "无方案定时计划",
          reportType: "daily",
          sendTime: "18:00",
          channels: ["email"],
        },
        "usr_1",
      ),
    ).rejects.toThrow("请先选择关联的报告方案");

    await service.createSchedule(
      TENANT_A,
      {
        name: "益生菌行业季报",
        reportType: "quarterly",
        quarterMonth: 3,
        monthDay: 31,
        sendTime: "18:00",
        channels: ["email"],
        promptId: "rpp_q1",
        systemPrompt: "重点关注 GPU 与液冷服务器",
      },
      "usr_1",
    );
    expect(dbQuery.mock.calls[0]?.[1]).toContain("rpp_q1");
    expect(dbQuery.mock.calls[0]?.[1]).toContain("重点关注 GPU 与液冷服务器");

    // Omitting promptId and systemPrompt should preserve existing values
    await service.updateSchedule(TENANT_A, "sch_1", {
      name: "益生菌行业季报",
      reportType: "quarterly",
      sendTime: "18:00",
      channels: ["email"],
      enabled: false,
    });
    expect(dbQuery.mock.calls[1]?.[1]?.[14]).toBe(false);
    expect(dbQuery.mock.calls[1]?.[1]?.[16]).toBe(false);

    // Passing empty string should clear schedule prompt override
    await service.updateSchedule(TENANT_A, "sch_1", {
      name: "益生菌行业季报",
      reportType: "quarterly",
      sendTime: "18:00",
      channels: ["email"],
      promptId: "rpp_q1",
      systemPrompt: "   ",
      enabled: true,
    });
    expect(dbQuery.mock.calls[2]?.[1]?.[14]).toBe(true);
    expect(dbQuery.mock.calls[2]?.[1]?.[15]).toBe("rpp_q1");
    expect(dbQuery.mock.calls[2]?.[1]?.[16]).toBe(true);
    expect(dbQuery.mock.calls[2]?.[1]?.[17]).toBeNull();
  });

  it("resolves named prompt profile by promptId and generates quarterly/yearly reports", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-06-30T10:30:00.000Z"));
    const dbQuery = jest.fn(async (sql: string, _params: unknown[] = []) => {
      if (sql.includes("SELECT r.*")) {
        return { rowCount: 1, rows: [{ id: "rpt_q", tenant_id: TENANT_A, report_type: "quarterly", status: "generated" }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const llm = {
      complete: jest.fn().mockResolvedValue({
        content: "# 2026年第2季度 益生菌研发季报\n\n## 核心摘要\n本季度菌株获批加速。",
        model: "test-model",
      }),
    } as unknown as LlmService;
    const settings = {
      get: jest.fn().mockResolvedValue({ maxDocuments: 40 }),
      getTenantReportPrompts: jest.fn().mockResolvedValue({
        profiles: [
          {
            id: "rpp_q1",
            name: "益生菌研发季报",
            description: "",
            reportType: "quarterly",
            groupIds: ["grp_probiotics"],
            mode: "template",
            fulltext: "",
            templateId: DEFAULT_BUILTIN_TEMPLATE_ID,
            templateValues: { report_period: "季报", industry: "益生菌" },
            renderedPrompt: "你是一名益生菌行业分析师，请输出季报。",
          },
          {
            id: "rpp_plain_q",
            name: "管理层季度简报",
            description: "",
            reportType: "quarterly",
            groupIds: [],
            mode: "fulltext",
            fulltext: "你是一名高管决策顾问，请提炼核心信号。",
            templateId: null,
            templateValues: {},
            renderedPrompt: "你是一名高管决策顾问，请提炼核心信号。",
          },
        ],
        templates: [...BUILTIN_REPORT_PROMPT_TEMPLATES],
        defaults: DEFAULT_REPORT_SYSTEM_PROMPTS,
        prompts: { daily: "", weekly: "", monthly: "", quarterly: "", yearly: "" },
        effective: DEFAULT_REPORT_SYSTEM_PROMPTS,
        customized: { daily: false, weekly: false, monthly: false, quarterly: false, yearly: false },
      }),
    } as unknown as SettingsService;

    const docsMock = makeDocumentsMock();
    const service = new ReportsService(
      { query: dbQuery } as unknown as PostgresService,
      docsMock,
      llm,
      { deliver: jest.fn() } as unknown as DeliveryService,
      settings,
    );

    await service.generateManual(TENANT_A, { reportType: "quarterly", promptId: "rpp_q1" }, "usr_1");

    expect(docsMock.listForReport).toHaveBeenCalledWith(
      TENANT_A,
      expect.any(String),
      ["grp_probiotics"],
      40,
      expect.any(String),
    );
    expect(llm.complete).toHaveBeenCalledWith(
      "你是一名益生菌行业分析师，请输出季报。",
      expect.stringContaining("建议标题：2026年第2季度 益生菌研发季报"),
    );
    const insertCall = dbQuery.mock.calls.find(([sql]) => (sql as string).includes("INSERT INTO reports"));
    expect(insertCall?.[1]).toEqual(expect.arrayContaining(["rpp_q1", "益生菌研发季报"]));

    // Also accepts system built-in plain-text prompt IDs directly and appends minimal period line
    await service.generateManual(
      TENANT_A,
      { reportType: "daily", promptId: "builtin_plain_executive" },
      "usr_1",
    );
    expect(llm.complete).toHaveBeenLastCalledWith(
      expect.stringMatching(/管理层决策简报[\s\S]*\n\n报告周期：日报$/),
      expect.any(String),
    );

    // Fulltext named profile transparently appends minimal period line to LLM only, keeping stored prompt clean
    await service.generateManual(
      TENANT_A,
      { reportType: "quarterly", promptId: "rpp_plain_q" },
      "usr_1",
    );
    expect(llm.complete).toHaveBeenLastCalledWith(
      "你是一名高管决策顾问，请提炼核心信号。\n\n报告周期：季报",
      expect.any(String),
    );
    const plainInsertCalls = dbQuery.mock.calls.filter(([sql]) => (sql as string).includes("INSERT INTO reports"));
    const lastPlainInsert = plainInsertCalls[plainInsertCalls.length - 1];
    expect(lastPlainInsert?.[1]).toContain("你是一名高管决策顾问，请提炼核心信号。");
    expect(lastPlainInsert?.[1]).not.toContain("报告周期：季报");
  });

  it("triggers quarterly and yearly schedules on matching period dates and forwards promptId", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-31T18:05:00.000Z"));
    const schedules = [
      {
        id: "sch_q4",
        tenant_id: TENANT_A,
        report_type: "quarterly",
        group_ids: [],
        timezone: "UTC",
        send_time: "18:00",
        week_day: 5,
        month_day: 31,
        quarter_month: 3,
        year_month: 12,
        channels: ["email"],
        recipients: ["a@example.com"],
        prompt_id: "rpp_q1",
      },
      {
        id: "sch_y2026",
        tenant_id: TENANT_A,
        report_type: "yearly",
        group_ids: [],
        timezone: "UTC",
        send_time: "18:00",
        week_day: 5,
        month_day: 31,
        quarter_month: 3,
        year_month: 12,
        channels: ["webhook"],
        recipients: [],
        prompt_id: "rpp_y1",
      },
      {
        id: "sch_q_skip",
        tenant_id: TENANT_A,
        report_type: "quarterly",
        group_ids: [],
        timezone: "UTC",
        send_time: "18:00",
        week_day: 5,
        month_day: 31,
        quarter_month: 1,
        year_month: 12,
        channels: ["webhook"],
        recipients: [],
        prompt_id: "rpp_q_skip",
      },
    ];
    const db = {
      query: jest.fn(async (sql: string) =>
        sql.includes("FROM report_schedules") ? { rowCount: schedules.length, rows: schedules } : { rowCount: 1, rows: [] },
      ),
    } as unknown as PostgresService;
    const reports = {
      generate: jest.fn().mockResolvedValue({ id: "rpt_sched" }),
    } as unknown as ReportsService;

    const scheduler = new ReportsScheduler(db, reports);
    await scheduler.tick();

    expect(reports.generate).toHaveBeenCalledTimes(2);
    expect(reports.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduleId: "sch_q4",
        reportType: "quarterly",
        periodKey: "quarterly:2026-Q4",
        promptId: "rpp_q1",
      }),
    );
    expect(reports.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduleId: "sch_y2026",
        reportType: "yearly",
        periodKey: "yearly:2026",
        promptId: "rpp_y1",
      }),
    );
  });

  it("forwards schedule custom system_prompt to ReportsService.generate during scheduled tick", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-08-21T18:05:00.000Z"));
    const schedule = {
      id: "sch_daily_1",
      tenant_id: TENANT_A,
      report_type: "daily",
      group_ids: [],
      timezone: "UTC",
      send_time: "18:00",
      week_day: 5,
      month_day: 31,
      channels: ["webhook"],
      recipients: [],
      system_prompt: "  只保留出海与海外定价权相关信号  ",
    };
    const db = {
      query: jest.fn(async (sql: string) =>
        sql.includes("FROM report_schedules") ? { rowCount: 1, rows: [schedule] } : { rowCount: 1, rows: [] },
      ),
    } as unknown as PostgresService;
    const reports = {
      generate: jest.fn().mockResolvedValue({ id: "rpt_3" }),
    } as unknown as ReportsService;

    const scheduler = new ReportsScheduler(db, reports);
    await scheduler.tick();

    expect(reports.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_A,
        reportType: "daily",
        scheduleId: "sch_daily_1",
        systemPrompt: "只保留出海与海外定价权相关信号",
      }),
    );
  });

  it("writes workspace custom report prompts into Agent report-writing skill when configured", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wec-work-prompt-ws-"));
    const previousRoot = process.env.AGENT_WORKSPACE_ROOT;
    process.env.AGENT_WORKSPACE_ROOT = tmpRoot;
    try {
      const workspace = new WorkspaceService();
      const session = await workspace.ensureWorkspace({
        tenantId: TENANT_A,
        conversationId: "chat_prompt_1",
        canWriteReports: true,
        currentTimeLabel: "2026-08-21",
        customReportPrompts: {
          daily: "优先追踪新能源车价格战与出海产能落地进展。",
          weekly: "",
        },
      });
      const skillContent = await fs.readFile(
        path.join(session.rootDir, "skills/report-writing/SKILL.md"),
        "utf8",
      );
      expect(skillContent).toContain("当前工作空间自定义报告系统提示词");
      expect(skillContent).toContain("优先追踪新能源车价格战与出海产能落地进展。");
      expect(skillContent).not.toContain("### 周报");
    } finally {
      if (previousRoot === undefined) delete process.env.AGENT_WORKSPACE_ROOT;
      else process.env.AGENT_WORKSPACE_ROOT = previousRoot;
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("runs report generation asynchronously via ReportAgentService and returns pending report immediately", async () => {
    const storedReports = new Map<string, Record<string, unknown>>();
    const dbQuery = jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("INSERT INTO reports")) {
        const id = String(params[0]);
        storedReports.set(id, {
          id,
          tenant_id: params[1],
          report_type: params[4],
          title: params[6],
          content_markdown: "",
          source_count: 0,
          document_count: 0,
          status: "pending",
          model: "agent",
          error: null,
          prompt_id: params[7],
          prompt_name: params[8],
          system_prompt: params[9],
        });
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("UPDATE reports") && sql.includes("status='generated'")) {
        const id = String(params[0]);
        const current = storedReports.get(id);
        if (current) {
          storedReports.set(id, {
            ...current,
            title: params[2],
            content_markdown: params[3],
            summary_markdown: params[4],
            source_count: params[5],
            document_count: params[6],
            status: "generated",
            model: params[7],
            error: null,
          });
        }
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("SELECT r.*")) {
        const id = String(params[0]);
        const row = storedReports.get(id);
        return row ? { rowCount: 1, rows: [row] } : { rowCount: 0, rows: [] };
      }
      return { rowCount: 1, rows: [] };
    });

    let resolveAgent!: (value: {
      contentMarkdown: string;
      model: string;
      documentCount: number;
      sourceCount: number;
      turns: number;
    }) => void;
    const agentPromise = new Promise<{
      contentMarkdown: string;
      model: string;
      documentCount: number;
      sourceCount: number;
      turns: number;
    }>((resolve) => {
      resolveAgent = resolve;
    });

    const reportAgent = {
      generateReport: jest.fn().mockReturnValue(agentPromise),
    } as unknown as ReportAgentService;

    const settings = {
      get: jest.fn().mockResolvedValue({ maxDocuments: 40 }),
      getTenantReportPrompts: jest.fn().mockResolvedValue({
        profiles: [
          {
            id: "rpp_daily_1",
            name: "益生菌市场日报",
            description: "",
            reportType: "daily",
            groupIds: [],
            mode: "fulltext",
            fulltext: "你是益生菌市场分析师。",
            templateId: null,
            templateValues: {},
            renderedPrompt: "你是益生菌市场分析师。",
          },
        ],
        templates: [...BUILTIN_REPORT_PROMPT_TEMPLATES],
        defaults: DEFAULT_REPORT_SYSTEM_PROMPTS,
        prompts: { daily: "", weekly: "", monthly: "", quarterly: "", yearly: "" },
        effective: DEFAULT_REPORT_SYSTEM_PROMPTS,
        customized: { daily: false, weekly: false, monthly: false, quarterly: false, yearly: false },
      }),
    } as unknown as SettingsService;

    const service = new ReportsService(
      { query: dbQuery } as unknown as PostgresService,
      makeDocumentsMock(),
      { complete: jest.fn() } as unknown as LlmService,
      { deliver: jest.fn() } as unknown as DeliveryService,
      settings,
      reportAgent,
    );

    const pendingReport = (await service.generateManual(
      TENANT_A,
      { reportType: "daily", promptId: "rpp_daily_1" },
      "usr_1",
    )) as { id: string; status: string };

    expect(pendingReport.status).toBe("pending");
    await expect(service.sendReport(TENANT_A, pendingReport.id, ["email"], ["a@example.com"])).rejects.toThrow(
      "正在后台生成中",
    );

    expect(reportAgent.generateReport).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_A,
        reportId: pendingReport.id,
        reportType: "daily",
        systemPrompt: "你是益生菌市场分析师。\n\n报告周期：日报",
      }),
    );

    resolveAgent({
      contentMarkdown: "# 2026年12月07日 益生菌市场日报\n\n## 本期检索说明\n今日暂无新文章，资料库最新文章发布于昨日。",
      model: "qwen3.8-flash-next",
      documentCount: 0,
      sourceCount: 0,
      turns: 3,
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const completed = (await service.getReport(TENANT_A, pendingReport.id)) as {
      status: string;
      model: string;
      content_markdown: string;
    };
    expect(completed.status).toBe("generated");
    expect(completed.model).toBe("qwen3.8-flash-next");
    expect(completed.content_markdown).toContain("今日暂无新文章");
  });

  it("renders separated platform system prompt and placeholder-based user prompt cleanly", () => {
    const { systemPrompt, userPrompt } = buildReportAgentPrompts({
      reportType: "weekly",
      suggestedTitle: "2026年第49周 益生菌周报",
      userReportPrompt: "聚焦益生菌赛道，保留原始标记 {{report_label}} 不被二次展开。",
      startIso: "2026-12-01T00:00:00.000+08:00",
      endIso: "2026-12-07T18:00:00.000+08:00",
      currentTimeLabel: "2026-12-07 18:00",
      groupIds: ["grp_bio"],
      groupNames: ["生物制造"],
      maxDocuments: 40,
    });

    // Platform system prompt stays strictly isolated from user business prompt
    expect(systemPrompt).toContain("reports/draft.md");
    expect(systemPrompt).toContain("reports/sources.json");
    expect(systemPrompt).not.toContain("益生菌赛道");

    // User prompt substitutes all task placeholders cleanly in a single pass
    expect(userPrompt).toContain("请为当前工作空间生成一份「周报」");
    expect(userPrompt).toContain("建议标题：2026年第49周 益生菌周报");
    expect(userPrompt).toContain("覆盖分组：生物制造（grp_bio）");
    expect(userPrompt).toContain(
      "intel articles search --after 2026-12-01T00:00:00.000+08:00 --before 2026-12-07T18:00:00.000+08:00 --group grp_bio --limit 40",
    );
    expect(userPrompt).toContain("聚焦益生菌赛道，保留原始标记 {{report_label}} 不被二次展开。");
    expect(userPrompt).not.toContain("{{suggested_title}}");
    expect(userPrompt).not.toContain("{{user_report_prompt}}");
  });
});
