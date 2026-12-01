import { NotFoundException } from "@nestjs/common";
import { PostgresService } from "../src/data/postgres.service";
import { DocumentsService } from "../src/documents/documents.service";
import { DeliveryService } from "../src/reports/delivery.service";
import { LlmService } from "../src/reports/llm.service";
import { ReportsService } from "../src/reports/reports.service";
import { SettingsService } from "../src/settings/settings.service";

const TENANT_A = "tnt_alpha";

function createService(query: jest.Mock) {
  return new ReportsService(
    { query } as unknown as PostgresService,
    {} as DocumentsService,
    {} as LlmService,
    {} as DeliveryService,
    {} as SettingsService,
  );
}

describe("report deletion", () => {
  afterEach(() => jest.restoreAllMocks());

  it("deletes a tenant report and returns its identity", async () => {
    const query = jest.fn().mockResolvedValue({
      rowCount: 1,
      rows: [{ id: "report-1", title: "市场周报" }],
    });
    const service = createService(query);

    await expect(service.deleteReport(TENANT_A, "report-1")).resolves.toEqual({
      deleted: true,
      id: "report-1",
      title: "市场周报",
    });
    expect(query).toHaveBeenCalledWith(
      "DELETE FROM reports WHERE id=$1 AND tenant_id=$2 RETURNING id,title",
      ["report-1", TENANT_A],
    );
  });

  it("returns not found when deleting a missing or cross-tenant report", async () => {
    const query = jest.fn().mockResolvedValue({ rowCount: 0, rows: [] });
    const service = createService(query);

    await expect(service.deleteReport(TENANT_A, "missing")).rejects.toBeInstanceOf(NotFoundException);
  });
});
