import { PostgresService } from "../src/data/postgres.service";
import { DocumentsService } from "../src/documents/documents.service";
import { DeliveryService } from "../src/reports/delivery.service";
import { LlmService } from "../src/reports/llm.service";
import { ReportsController } from "../src/reports/reports.controller";
import { ReportsService } from "../src/reports/reports.service";
import { SettingsService } from "../src/settings/settings.service";

const TENANT_A = "tnt_alpha";

interface TestProfile {
  id: string;
  name: string;
  description: string;
  reportType: "daily";
  groupIds: string[];
  mode: "fulltext";
  fulltext: string;
  templateId: null;
  templateValues: Record<string, string>;
  renderedPrompt: string;
  deliveryChannels?: string[];
  deliveryRecipients?: string[];
  periodScope?: "current" | "previous";
}

function makeProfile(overrides: Partial<TestProfile> = {}): TestProfile {
  return {
    id: "rpp_test",
    name: "测试日报",
    description: "",
    reportType: "daily",
    groupIds: [],
    mode: "fulltext",
    fulltext: "生成每日测试报告。",
    templateId: null,
    templateValues: {},
    renderedPrompt: "生成每日测试报告。",
    deliveryChannels: ["wecom", "email"],
    deliveryRecipients: ["UserA", "analyst@example.com"],
    periodScope: "current",
    ...overrides,
  };
}

function makeHarness(options: {
  profile?: TestProfile;
  schedule?: Record<string, unknown> | null;
}) {
  const profile = options.profile ?? makeProfile();
  const dbQuery = jest.fn(async (sql: string) => {
    if (sql.includes("FROM report_schedules")) {
      return { rowCount: options.schedule ? 1 : 0, rows: options.schedule ? [options.schedule] : [] };
    }
    if (sql.includes("SELECT r.*")) {
      return {
        rowCount: 1,
        rows: [{ id: "rpt_manual", tenant_id: TENANT_A, report_type: "daily", status: "generated" }],
      };
    }
    return { rowCount: 1, rows: [] };
  });
  const documents = {
    listForReport: jest.fn().mockResolvedValue([]),
  } as unknown as DocumentsService;
  const llm = { complete: jest.fn() } as unknown as LlmService;
  const delivery = {
    deliver: jest.fn().mockResolvedValue([{ channel: "wecom", recipient: "UserA", status: "delivered" }]),
  } as unknown as DeliveryService;
  const settings = {
    get: jest.fn().mockResolvedValue({ maxDocuments: 40 }),
    getTenantReportPrompts: jest.fn().mockResolvedValue({ profiles: [profile], templates: [] }),
  } as unknown as SettingsService;
  const service = new ReportsService(
    { query: dbQuery } as unknown as PostgresService,
    documents,
    llm,
    delivery,
    settings,
  );
  return { service, delivery, documents, settings };
}

describe("authoritative scheme run and delivery", () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("keeps the generic manual generate endpoint archive-only even when callers try to pass delivery fields", async () => {
    const { service, delivery } = makeHarness({});
    await service.generateManual(
      TENANT_A,
      {
        reportType: "daily",
        // Legacy/attacker supplied delivery fields must be ignored by the preview-only entry
        ...({ send: true, channels: ["wecom"], recipients: ["UserA"] } as object),
      },
      "usr_1",
    );
    expect(delivery.deliver).not.toHaveBeenCalled();
  });

  it("resolves saved scheme delivery config on the server and delivers once after generation", async () => {
    const schedule = {
      channels: ["email"],
      recipients: ["legacy@example.com"],
      period_scope: "previous",
      report_type: "daily",
      send_time: "09:00",
      week_day: 5,
      month_day: 31,
      quarter_month: 3,
      year_month: 12,
    };
    const { service, delivery, documents } = makeHarness({
      profile: makeProfile({ periodScope: "current" }),
      schedule,
    });

    const result = await service.runReportProfileNow(TENANT_A, "rpp_test", "usr_1", true);

    expect(result.delivery).toEqual({
      requested: true,
      channels: ["wecom", "email"],
      recipients: ["UserA", "analyst@example.com"],
    });
    expect(delivery.deliver).toHaveBeenCalledTimes(1);
    expect(delivery.deliver).toHaveBeenCalledWith(
      expect.objectContaining({ id: "rpt_manual", tenant_id: TENANT_A }),
      ["wecom", "email"],
      ["UserA", "analyst@example.com"],
      TENANT_A,
    );
    // Explicit scheme values win over the linked primary schedule config
    const listCall = (documents.listForReport as jest.Mock).mock.calls[0];
    expect(listCall[0]).toBe(TENANT_A);
    expect(listCall[1]).not.toBe("2026-12-15T16:00:00.000Z");
  });

  it("skips delivery without send permission and reports the authoritative reason", async () => {
    const { service, delivery } = makeHarness({});
    const result = await service.runReportProfileNow(TENANT_A, "rpp_test", "usr_1", false);
    expect(result.delivery).toEqual({
      requested: false,
      channels: [],
      recipients: [],
      reason: "missing_send_permission",
    });
    expect(delivery.deliver).not.toHaveBeenCalled();
  });

  it("treats explicit empty scheme channels as archive-only even if the linked schedule has channels", async () => {
    const { service, delivery } = makeHarness({
      profile: makeProfile({ deliveryChannels: [], deliveryRecipients: [], periodScope: "current" }),
      schedule: {
        channels: ["wecom"],
        recipients: ["UserA"],
        period_scope: "previous",
        report_type: "daily",
        send_time: "09:00",
      },
    });
    const result = await service.runReportProfileNow(TENANT_A, "rpp_test", "usr_1", true);
    expect(result.delivery).toEqual({
      requested: false,
      channels: [],
      recipients: [],
      reason: "no_channels",
    });
    expect(delivery.deliver).not.toHaveBeenCalled();
  });

  it("falls back to the primary schedule (even paused) for legacy schemes and infers its period scope", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-17T10:00:00.000Z"));
    const legacyProfile = makeProfile({
      deliveryChannels: undefined,
      deliveryRecipients: undefined,
      periodScope: undefined,
    });
    delete legacyProfile.deliveryChannels;
    delete legacyProfile.deliveryRecipients;
    delete legacyProfile.periodScope;
    const { service, delivery, documents } = makeHarness({
      profile: legacyProfile,
      schedule: {
        channels: ["webhook"],
        recipients: [],
        period_scope: null,
        report_type: "daily",
        send_time: "09:00",
        week_day: 5,
        month_day: 31,
        quarter_month: 3,
        year_month: 12,
      },
    });

    const result = await service.runReportProfileNow(TENANT_A, "rpp_test", "usr_1", true);

    expect(result.delivery).toEqual({
      requested: true,
      channels: ["webhook"],
      recipients: [],
    });
    expect(delivery.deliver).toHaveBeenCalledTimes(1);
    expect(delivery.deliver).toHaveBeenCalledWith(
      expect.objectContaining({ id: "rpt_manual" }),
      ["webhook"],
      [],
      TENANT_A,
    );
    const listCall = (documents.listForReport as jest.Mock).mock.calls[0];
    expect(listCall[1]).toBe("2026-12-15T16:00:00.000Z");
    expect(listCall[4]).toBe("2026-12-16T15:59:59.999Z");
  });

  it("rejects unknown schemes instead of generating from client supplied config", async () => {
    const { service, delivery } = makeHarness({});
    await expect(
      service.runReportProfileNow(TENANT_A, "rpp_missing", "usr_1", true),
    ).rejects.toThrow("报告方案不存在或不属于当前工作空间");
    expect(delivery.deliver).not.toHaveBeenCalled();
  });
});

describe("run report scheme endpoint permissions", () => {
  it("passes reports:send capability from the tenant context to the service", async () => {
    const reports = { runReportProfileNow: jest.fn().mockResolvedValue({ report: {}, delivery: {} }) };
    const controller = new ReportsController(reports as unknown as ReportsService, {} as never);
    const actor = { id: "usr_1" } as never;

    await controller.runProfileNow(
      TENANT_A,
      { permissions: ["reports:write", "reports:send"] } as never,
      actor,
      "rpp_test",
    );
    expect(reports.runReportProfileNow).toHaveBeenLastCalledWith(TENANT_A, "rpp_test", "usr_1", true);

    await controller.runProfileNow(
      TENANT_A,
      { permissions: ["reports:write"] } as never,
      actor,
      "rpp_test",
    );
    expect(reports.runReportProfileNow).toHaveBeenLastCalledWith(TENANT_A, "rpp_test", "usr_1", false);
  });
});
