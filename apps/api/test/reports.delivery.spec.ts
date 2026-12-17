import { PostgresService } from "../src/data/postgres.service";
import { DocumentsService } from "../src/documents/documents.service";
import { DeliveryService } from "../src/reports/delivery.service";
import { LlmService } from "../src/reports/llm.service";
import { ReportsService } from "../src/reports/reports.service";
import { SettingsService } from "../src/settings/settings.service";

const TENANT_A = "tnt_alpha";

describe("report immediate generation delivery", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("delivers once after manual generation only when send is explicitly requested", async () => {
    const dbQuery = jest.fn(async (sql: string) => {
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
    const delivery = { deliver: jest.fn().mockResolvedValue([]) } as unknown as DeliveryService;
    const settings = {
      get: jest.fn().mockResolvedValue({ maxDocuments: 40 }),
    } as unknown as SettingsService;
    const service = new ReportsService(
      { query: dbQuery } as unknown as PostgresService,
      documents,
      llm,
      delivery,
      settings,
    );

    // 1) Preview-only manual generation (no send) must not deliver
    await service.generateManual(TENANT_A, { reportType: "daily" }, "usr_1");
    expect(delivery.deliver).not.toHaveBeenCalled();

    // 2) Scheme card immediate execution passes saved scheme delivery config through and delivers once
    await service.generateManual(
      TENANT_A,
      {
        reportType: "daily",
        periodScope: "previous",
        groupIds: [],
        send: true,
        channels: ["wecom", "email"],
        recipients: ["UserA", "analyst@example.com"],
      },
      "usr_1",
    );
    expect(delivery.deliver).toHaveBeenCalledTimes(1);
    expect(delivery.deliver).toHaveBeenCalledWith(
      expect.objectContaining({ id: "rpt_manual", tenant_id: TENANT_A }),
      ["wecom", "email"],
      ["UserA", "analyst@example.com"],
      TENANT_A,
    );
  });
});
