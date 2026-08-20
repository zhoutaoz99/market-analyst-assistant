import { ConflictException, Logger } from "@nestjs/common";
import { PostgresService } from "../src/data/postgres.service";
import { IngestionScheduler } from "../src/ingestion/ingestion.scheduler";
import { IngestionService } from "../src/ingestion/ingestion.service";

describe("IngestionScheduler", () => {
  afterEach(() => jest.restoreAllMocks());

  it("skips the tick while another provider refresh is running", async () => {
    const db = { query: jest.fn() } as unknown as PostgresService;
    const ingestion = {
      isProviderRefreshRunning: jest.fn().mockReturnValue(true),
      syncSource: jest.fn(),
    } as unknown as IngestionService;
    const scheduler = new IngestionScheduler(db, ingestion);

    await scheduler.tick();

    expect(db.query).not.toHaveBeenCalled();
    expect(ingestion.syncSource).not.toHaveBeenCalled();
  });

  it("treats a sync conflict caused by a race as normal deferral", async () => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const db = {
      query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [{ id: "source-1" }] }),
    } as unknown as PostgresService;
    const ingestion = {
      isProviderRefreshRunning: jest.fn().mockReturnValue(false),
      syncSource: jest.fn().mockRejectedValue(new ConflictException("busy")),
    } as unknown as IngestionService;
    const scheduler = new IngestionScheduler(db, ingestion);

    await scheduler.tick();

    expect(ingestion.syncSource).toHaveBeenCalledWith("source-1", true);
    expect(warn).not.toHaveBeenCalled();
  });
});
