import { BadRequestException } from "@nestjs/common";
import { PostgresService } from "../src/data/postgres.service";
import {
  BUILTIN_REPORT_PROMPT_TEMPLATES,
  DEFAULT_BUILTIN_TEMPLATE_ID,
  extractTemplateFieldKeys,
  renderReportPromptTemplate,
} from "../src/reports/report-prompt-templates";
import { DEFAULT_REPORT_SYSTEM_PROMPTS } from "../src/reports/reports.types";
import {
  clampMp2RssPollIntervalSec,
  DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
  SettingsService,
} from "../src/settings/settings.service";

describe("SettingsService (Mp2RSS global poll interval)", () => {
  const originalEnv = process.env.MP2RSS_POLL_INTERVAL_SEC;

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.MP2RSS_POLL_INTERVAL_SEC;
    else process.env.MP2RSS_POLL_INTERVAL_SEC = originalEnv;
  });

  it("clamps poll interval to [300, 86400] seconds", () => {
    expect(clampMp2RssPollIntervalSec(60)).toBe(300);
    expect(clampMp2RssPollIntervalSec(1800)).toBe(1800);
    expect(clampMp2RssPollIntervalSec(100000)).toBe(86400);
    expect(clampMp2RssPollIntervalSec("invalid")).toBe(DEFAULT_MP2RSS_POLL_INTERVAL_SEC);
  });

  it("falls back to default or env pollIntervalSec for legacy stored mp2rss settings", async () => {
    process.env.MP2RSS_POLL_INTERVAL_SEC = "3600";
    const db = {
      query: jest.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
    } as unknown as PostgresService;
    const service = new SettingsService(db);

    const mp2rss = await service.get("mp2rss");
    expect(mp2rss.pollIntervalSec).toBe(3600);

    const readiness = await service.getReadiness();
    expect(readiness.mp2rssPollIntervalSec).toBe(3600);
  });

  it("updates global mp2rss pollIntervalSec and propagates it to existing mp2rss sources", async () => {
    let storedPayload: { sealed?: string } | null = null;
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith("SELECT value FROM app_settings")) {
        return storedPayload ? { rowCount: 1, rows: [{ value: storedPayload }] } : { rowCount: 0, rows: [] };
      }
      if (sql.startsWith("INSERT INTO app_settings")) {
        storedPayload = JSON.parse(String(params?.[1] ?? "{}")) as { sealed?: string };
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 3, rows: [] };
    });
    const service = new SettingsService({ query } as unknown as PostgresService);

    const next = await service.updateMp2RssPollInterval(900);
    expect(next.pollIntervalSec).toBe(900);

    const reloaded = await service.get("mp2rss");
    expect(reloaded.pollIntervalSec).toBe(900);

    const updateSourcesCall = query.mock.calls.find(([sql]) => (sql as string).includes("UPDATE sources s"));
    expect(updateSourcesCall?.[1]).toEqual([900]);
  });

  it("manages tenant-scoped report system prompts with fallback to built-in defaults", async () => {
    let stored: Record<string, string> | null = null;
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT value FROM tenant_settings")) {
        return stored ? { rowCount: 1, rows: [{ value: stored }] } : { rowCount: 0, rows: [] };
      }
      if (sql.includes("INSERT INTO tenant_settings")) {
        stored = JSON.parse(String(params?.[1] ?? "{}")) as Record<string, string>;
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    });
    const service = new SettingsService({ query } as unknown as PostgresService);

    const initial = await service.getTenantReportPrompts("tnt_alpha");
    expect(initial.effective).toEqual(DEFAULT_REPORT_SYSTEM_PROMPTS);
    expect(initial.customized).toEqual({
      daily: false,
      weekly: false,
      monthly: false,
      quarterly: false,
      yearly: false,
    });

    const updated = await service.updateTenantReportPrompts(
      "tnt_alpha",
      {
        daily: "  重点关注 AI 算力芯片、服务器出货与云厂商资本开支，按重要性排序输出日报。  ",
        weekly: DEFAULT_REPORT_SYSTEM_PROMPTS.weekly,
      },
      "usr_1",
    );
    expect(updated.customized).toEqual({
      daily: true,
      weekly: false,
      monthly: false,
      quarterly: false,
      yearly: false,
    });
    expect(updated.effective.daily).toBe("重点关注 AI 算力芯片、服务器出货与云厂商资本开支，按重要性排序输出日报。");
    expect(updated.prompts.weekly).toBe("");
    expect(updated.effective.weekly).toBe(DEFAULT_REPORT_SYSTEM_PROMPTS.weekly);

    const reset = await service.updateTenantReportPrompts("tnt_alpha", { daily: "   " }, "usr_1");
    expect(reset.customized.daily).toBe(false);
    expect(reset.effective.daily).toBe(DEFAULT_REPORT_SYSTEM_PROMPTS.daily);
  });

  it("supports template mode, custom prompt templates CRUD, and safe fallback on template deletion", async () => {
    let stored: Record<string, unknown> | null = null;
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT value FROM tenant_settings")) {
        return stored ? { rowCount: 1, rows: [{ value: stored }] } : { rowCount: 0, rows: [] };
      }
      if (sql.includes("INSERT INTO tenant_settings")) {
        stored = JSON.parse(String(params?.[1] ?? "{}")) as Record<string, unknown>;
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    });
    const service = new SettingsService({ query } as unknown as PostgresService);

    // 1. Switch daily to built-in template mode with industry = 益生菌
    const withPreset = await service.updateTenantReportPrompts(
      "tnt_alpha",
      {
        configs: {
          daily: {
            mode: "template",
            templateId: DEFAULT_BUILTIN_TEMPLATE_ID,
            templateValues: { industry: "益生菌", focus_topics: "新菌株获批、临床循证" },
          },
        },
      },
      "usr_1",
    );
    expect(withPreset.configs.daily.mode).toBe("template");
    expect(withPreset.configs.daily.templateId).toBe(DEFAULT_BUILTIN_TEMPLATE_ID);
    expect(withPreset.customized.daily).toBe(true);
    expect(withPreset.effective.daily).toContain("益生菌");
    expect(withPreset.effective.daily).toContain("新菌株获批、临床循证");
    expect(withPreset.effective.daily).toContain("形成日报");
    expect(withPreset.effective.daily).not.toContain("重点关注公司/品牌：");
    expect(withPreset.effective.daily).not.toContain("{{");

    // 2. Create a user custom template with Chinese placeholders
    const created = await service.createTenantReportPromptTemplate(
      "tnt_alpha",
      {
        name: "益生菌大客户专属模板",
        description: "聚焦B2B原料与大客户动态",
        content:
          "你是「{{行业}}」B2B分析师，请输出{{reportType}}。\n{{#大客户}}重点跟踪客户：{{大客户}}。{{/大客户}}\n仅使用原文事实。",
        fields: [{ key: "行业", label: "目标行业", defaultValue: "益生菌" }],
      },
      "usr_1",
    );
    expect(created.template.builtin).toBe(false);
    expect(created.template.fields.map((f) => f.key)).toEqual(["行业", "reportType", "大客户"]);
    expect(created.settings.templates.some((t) => t.id === created.template.id)).toBe(true);

    // 3. Bind daily to the new custom template
    const usingCustom = await service.updateTenantReportPrompts(
      "tnt_alpha",
      {
        configs: {
          daily: {
            mode: "template",
            templateId: created.template.id,
            templateValues: { 大客户: "伊利、蒙牛" },
          },
        },
      },
      "usr_1",
    );
    expect(usingCustom.effective.daily).toBe(
      "你是「益生菌」B2B分析师，请输出日报。\n重点跟踪客户：伊利、蒙牛。\n仅使用原文事实。",
    );

    // 4. Updating the custom template refreshes the effective prompt automatically
    const updatedTpl = await service.updateTenantReportPromptTemplate(
      "tnt_alpha",
      created.template.id,
      {
        name: "益生菌大客户专属模板 v2",
        content:
          "你是「{{行业}}」资深分析师，请输出{{reportType}}。\n{{#大客户}}核心客户：{{大客户}}。{{/大客户}}",
        fields: [{ key: "行业", label: "目标行业", defaultValue: "益生菌" }],
      },
      "usr_1",
    );
    expect(updatedTpl.settings.effective.daily).toBe(
      "你是「益生菌」资深分析师，请输出日报。\n核心客户：伊利、蒙牛。",
    );

    // 5. Built-in templates cannot be edited or deleted
    await expect(
      service.updateTenantReportPromptTemplate(
        "tnt_alpha",
        BUILTIN_REPORT_PROMPT_TEMPLATES[0].id,
        { name: "hack", content: "hack" },
        "usr_1",
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.deleteTenantReportPromptTemplate("tnt_alpha", BUILTIN_REPORT_PROMPT_TEMPLATES[0].id, "usr_1"),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 6. Deleting an in-use custom template preserves its rendered prompt by converting to fulltext
    const deleted = await service.deleteTenantReportPromptTemplate("tnt_alpha", created.template.id, "usr_1");
    expect(deleted.deleted).toBe(true);
    expect(deleted.settings.configs.daily.mode).toBe("fulltext");
    expect(deleted.settings.effective.daily).toBe(
      "你是「益生菌」资深分析师，请输出日报。\n核心客户：伊利、蒙牛。",
    );

    // 7. Supports creating reusable plain-text (fulltext) prompts alongside template prompts
    const plainCreated = await service.createTenantReportPromptTemplate(
      "tnt_alpha",
      {
        name: "益生菌纯文本直出提示词",
        description: "不拆字段，直接作为完整 System Prompt 使用",
        kind: "fulltext",
        content: "你是益生菌行业首席分析师，保留 {{原文标记}} 且不拆分占位符，输出精炼日报。",
      },
      "usr_1",
    );
    expect(plainCreated.template.kind).toBe("fulltext");
    expect(plainCreated.template.fields).toEqual([]);
    expect(renderReportPromptTemplate(plainCreated.template, "daily", {})).toBe(
      "你是益生菌行业首席分析师，保留 {{原文标记}} 且不拆分占位符，输出精炼日报。",
    );
    expect(plainCreated.settings.templates.some((t) => t.id === "builtin_plain_standard" && t.kind === "fulltext")).toBe(
      true,
    );
    expect(plainCreated.settings.templates.some((t) => t.id === "builtin_plain_daily" && t.kind === "fulltext")).toBe(
      true,
    );
    expect(plainCreated.settings.templates.some((t) => t.id === "builtin_plain_weekly" && t.kind === "fulltext")).toBe(
      true,
    );
    expect(plainCreated.settings.templates.some((t) => t.id === "builtin_plain_monthly" && t.kind === "fulltext")).toBe(
      true,
    );
  });

  it("extracts period placeholder as a fillable field and renders conditional lines cleanly", () => {
    const content = [
      "{{#行业}}聚焦行业：{{行业}}{{/行业}}",
      "{{#竞品}}关注竞品：{{竞品}}{{/竞品}}",
      "请输出{{报告周期}}，附加：{{补充}}",
    ].join("\n");
    expect(extractTemplateFieldKeys(content)).toEqual(["行业", "竞品", "报告周期", "补充"]);
    expect(
      renderReportPromptTemplate(
        { content, fields: [] },
        "quarterly",
        { 行业: "益生菌", 补充: "附表格" },
      ),
    ).toBe("聚焦行业：益生菌\n请输出季报，附加：附表格");
    expect(
      renderReportPromptTemplate(
        { content, fields: [] },
        "yearly",
        { 行业: "益生菌", 报告周期: "年度深度复盘年报", 补充: "附表格" },
      ),
    ).toBe("聚焦行业：益生菌\n请输出年度深度复盘年报，附加：附表格");
  });

  it("supports creating, updating, and safely deleting multiple named report prompt profiles including quarterly and yearly", async () => {
    let stored: Record<string, unknown> | null = null;
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT value FROM tenant_settings")) {
        return stored ? { rowCount: 1, rows: [{ value: stored }] } : { rowCount: 0, rows: [] };
      }
      if (sql.includes("INSERT INTO tenant_settings")) {
        stored = JSON.parse(String(params?.[1] ?? "{}")) as Record<string, unknown>;
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 1, rows: [] };
    });
    const service = new SettingsService({ query } as unknown as PostgresService);

    const dailyProfile = await service.createTenantReportPromptProfile(
      "tnt_alpha",
      {
        name: "益生菌市场日报",
        reportType: "daily",
        groupIds: ["grp_probiotics", "grp_probiotics", "  "],
        mode: "template",
        templateId: DEFAULT_BUILTIN_TEMPLATE_ID,
        templateValues: { report_period: "日报", industry: "益生菌" },
      },
      "usr_1",
    );
    expect(dailyProfile.profile.groupIds).toEqual(["grp_probiotics"]);
    const quarterlyProfile = await service.createTenantReportPromptProfile(
      "tnt_alpha",
      {
        name: "益生菌研发季报",
        reportType: "quarterly",
        mode: "template",
        templateId: DEFAULT_BUILTIN_TEMPLATE_ID,
        templateValues: { report_period: "季报", industry: "益生菌与微生态" },
      },
      "usr_1",
    );
    const yearlyProfile = await service.createTenantReportPromptProfile(
      "tnt_alpha",
      {
        name: "行业年度复盘年报",
        reportType: "yearly",
        mode: "fulltext",
        fulltext: "你是年度行业复盘分析师，请基于全年文章形成结构化年报。",
      },
      "usr_1",
    );

    expect(yearlyProfile.settings.profiles).toHaveLength(3);
    expect(dailyProfile.profile.renderedPrompt).toContain("形成日报");
    expect(quarterlyProfile.profile.renderedPrompt).toContain("形成季报");
    expect(quarterlyProfile.profile.renderedPrompt).toContain("益生菌与微生态");
    expect(yearlyProfile.profile.renderedPrompt).toContain("结构化年报");

    const deleted = await service.deleteTenantReportPromptProfile(
      "tnt_alpha",
      quarterlyProfile.profile.id,
      "usr_1",
    );
    expect(deleted.deleted).toBe(true);
    expect(deleted.settings.profiles).toHaveLength(2);
    const scheduleDeleteCall = query.mock.calls.find(([sql]) =>
      (sql as string).includes("DELETE FROM report_schedules"),
    );
    expect(scheduleDeleteCall?.[1]).toEqual([
      "tnt_alpha",
      quarterlyProfile.profile.id,
    ]);
  });

  it("persists scheme-level delivery config, preserves it when omitted, and keeps legacy profiles compatible", async () => {
    let stored: Record<string, unknown> | null = null;
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT value FROM tenant_settings")) {
        return stored ? { rowCount: 1, rows: [{ value: stored }] } : { rowCount: 0, rows: [] };
      }
      if (sql.includes("INSERT INTO tenant_settings")) {
        stored = JSON.parse(String(params?.[1] ?? "{}")) as Record<string, unknown>;
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 1, rows: [] };
    });
    const service = new SettingsService({ query } as unknown as PostgresService);

    const created = await service.createTenantReportPromptProfile(
      "tnt_alpha",
      {
        name: "每日投递日报",
        reportType: "daily",
        mode: "fulltext",
        fulltext: "生成每日行业情报。",
        deliveryChannels: ["wecom", "email", "wecom", "invalid-channel"],
        deliveryRecipients: [" a@example.com ", "a@example.com", "UserA", ""],
        periodScope: "previous",
      },
      "usr_1",
    );
    expect(created.profile.deliveryChannels).toEqual(["wecom", "email"]);
    expect(created.profile.deliveryRecipients).toEqual(["a@example.com", "UserA"]);
    expect(created.profile.periodScope).toBe("previous");

    // Re-reading from stored settings keeps the sanitized delivery config
    const reloaded = await service.getTenantReportPrompts("tnt_alpha");
    expect(reloaded.profiles[0]?.deliveryChannels).toEqual(["wecom", "email"]);
    expect(reloaded.profiles[0]?.deliveryRecipients).toEqual(["a@example.com", "UserA"]);
    expect(reloaded.profiles[0]?.periodScope).toBe("previous");

    // Old clients that do not send delivery fields must not wipe existing delivery config
    const preserved = await service.updateTenantReportPromptProfile(
      "tnt_alpha",
      created.profile.id,
      {
        name: "每日投递日报（改名）",
        reportType: "daily",
        mode: "fulltext",
        fulltext: "生成每日行业情报。",
      },
      "usr_1",
    );
    expect(preserved.profile.name).toBe("每日投递日报（改名）");
    expect(preserved.profile.deliveryChannels).toEqual(["wecom", "email"]);
    expect(preserved.profile.deliveryRecipients).toEqual(["a@example.com", "UserA"]);
    expect(preserved.profile.periodScope).toBe("previous");

    // Explicit empty channels mean archive-only manual generation
    const cleared = await service.updateTenantReportPromptProfile(
      "tnt_alpha",
      created.profile.id,
      {
        name: "每日投递日报",
        reportType: "daily",
        mode: "fulltext",
        fulltext: "生成每日行业情报。",
        deliveryChannels: [],
        deliveryRecipients: [],
        periodScope: "current",
      },
      "usr_1",
    );
    expect(cleared.profile.deliveryChannels).toEqual([]);
    expect(cleared.profile.deliveryRecipients).toEqual([]);
    expect(cleared.profile.periodScope).toBe("current");

    // Legacy stored profiles without delivery fields stay undefined so the caller can fall back to the primary schedule
    stored = {
      profiles: [
        {
          id: "rpp_legacy_daily",
          name: "旧版日报方案",
          reportType: "daily",
          mode: "fulltext",
          fulltext: "旧版提示词",
        },
      ],
    };
    const legacy = await service.getTenantReportPrompts("tnt_alpha");
    expect(legacy.profiles).toHaveLength(1);
    expect(legacy.profiles[0]?.deliveryChannels).toBeUndefined();
    expect(legacy.profiles[0]?.deliveryRecipients).toBeUndefined();
    expect(legacy.profiles[0]?.periodScope).toBeUndefined();
  });
});
