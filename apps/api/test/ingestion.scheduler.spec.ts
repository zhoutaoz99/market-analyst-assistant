import { ConflictException, Logger } from "@nestjs/common";
import { PostgresService } from "../src/data/postgres.service";
import { IngestionScheduler } from "../src/ingestion/ingestion.scheduler";
import { IngestionService } from "../src/ingestion/ingestion.service";
import { Mp2RssProvider } from "../src/providers/mp2rss.provider";
import { ProviderError } from "../src/providers/provider.types";
import { SettingsService } from "../src/settings/settings.service";

function mockSettings(pollIntervalSec = 1800) {
  return {
    get: jest.fn().mockResolvedValue({
      baseUrl: "https://mp2rss.bugcode.dev",
      feedKey: "test-key",
      pollIntervalSec,
    }),
  } as unknown as SettingsService;
}

describe("IngestionScheduler", () => {
  afterEach(() => jest.restoreAllMocks());

  it("skips the tick while another scheduled sync is running", async () => {
    const db = { query: jest.fn() } as unknown as PostgresService;
    const ingestion = { syncSource: jest.fn() } as unknown as IngestionService;
    const mp2rss = { listSubscriptions: jest.fn() } as unknown as Mp2RssProvider;
    const scheduler = new IngestionScheduler(db, ingestion, mp2rss, mockSettings());
    (scheduler as unknown as { running: boolean }).running = true;

    await scheduler.tick();

    expect(db.query).not.toHaveBeenCalled();
    expect(mp2rss.listSubscriptions).not.toHaveBeenCalled();
    expect(ingestion.syncSource).not.toHaveBeenCalled();
  });

  it("skips article fetching when mpLastArticleAt has not advanced and schedules with global pollIntervalSec", async () => {
    jest.spyOn(Math, "random").mockReturnValue(0);
    const clientQuery = jest.fn().mockResolvedValue({ rowCount: 1, rows: [] });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{
          id: "source-1",
          name: "公众号 A",
          binding_id: "bind-1",
          provider_source_id: "2234567",
          last_success_at: new Date("2026-11-27T08:00:00Z"),
          provider_config: { mp_last_article_at: 1776854096000 },
        }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const ingestion = { syncSource: jest.fn() } as unknown as IngestionService;
    const mp2rss = {
      listSubscriptions: jest.fn().mockResolvedValue([{
        mpId: 2234567,
        mpName: "公众号 A",
        mpAvatarUrl: null,
        createdAt: new Date(1776553200000),
        mpLastArticleAt: new Date(1776854096000),
        mpLastArticleAtMs: 1776854096000,
      }]),
    } as unknown as Mp2RssProvider;
    const scheduler = new IngestionScheduler(db, ingestion, mp2rss, mockSettings(3600));

    await scheduler.tick();

    expect(ingestion.syncSource).not.toHaveBeenCalled();
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("last_sync_created=0"),
      ["bind-1", expect.any(String)],
    );
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE sources"),
      ["source-1", "公众号 A", 3600, 3600],
    );
  });

  it("syncs articles and persists mp_last_article_at when new articles exist", async () => {
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{
            id: "source-1",
            name: "公众号 A",
            poll_interval_sec: 1800,
            binding_id: "bind-1",
            provider_source_id: "2234567",
            last_success_at: new Date("2026-11-27T08:00:00Z"),
            provider_config: { mp_last_article_at: 1776800000000 },
          }],
        })
        .mockResolvedValue({ rowCount: 1, rows: [] }),
    } as unknown as PostgresService;
    const ingestion = {
      syncSource: jest.fn().mockResolvedValue({ status: "success" }),
    } as unknown as IngestionService;
    const mp2rss = {
      listSubscriptions: jest.fn().mockResolvedValue([{
        mpId: 2234567,
        mpName: "公众号 A（改名）",
        mpAvatarUrl: null,
        createdAt: new Date(1776553200000),
        mpLastArticleAt: new Date(1776854096000),
        mpLastArticleAtMs: 1776854096000,
      }]),
    } as unknown as Mp2RssProvider;
    const scheduler = new IngestionScheduler(db, ingestion, mp2rss, mockSettings());

    await scheduler.tick();

    expect(ingestion.syncSource).toHaveBeenCalledWith("source-1", true);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE source_provider_bindings"),
      ["bind-1", expect.stringContaining("1776854096000")],
    );
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE sources SET name=$2"),
      ["source-1", "公众号 A（改名）"],
    );
  });

  it("marks binding degraded when account is missing from remote subscriptions", async () => {
    const clientQuery = jest.fn().mockResolvedValue({ rowCount: 1, rows: [] });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{
          id: "source-1",
          name: "已退订号",
          poll_interval_sec: 1800,
          binding_id: "bind-1",
          provider_source_id: "99999",
          last_success_at: null,
          provider_config: {},
        }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const ingestion = { syncSource: jest.fn() } as unknown as IngestionService;
    const mp2rss = {
      listSubscriptions: jest.fn().mockResolvedValue([]),
    } as unknown as Mp2RssProvider;

    await new IngestionScheduler(db, ingestion, mp2rss, mockSettings()).tick();

    expect(ingestion.syncSource).not.toHaveBeenCalled();
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("SET status='degraded'"),
      ["bind-1", "该公众号在 Mp2RSS 中未订阅或已取消订阅"],
    );
  });

  it("treats a sync conflict caused by a race as normal deferral", async () => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{
          id: "source-1",
          name: "公众号 A",
          poll_interval_sec: 1800,
          binding_id: "bind-1",
          provider_source_id: "2234567",
          last_success_at: null,
          provider_config: {},
        }],
      }),
    } as unknown as PostgresService;
    const ingestion = {
      syncSource: jest.fn().mockRejectedValue(new ConflictException("busy")),
    } as unknown as IngestionService;
    const mp2rss = {
      listSubscriptions: jest.fn().mockResolvedValue([{
        mpId: 2234567,
        mpName: "公众号 A",
        mpAvatarUrl: null,
        createdAt: null,
        mpLastArticleAt: null,
        mpLastArticleAtMs: null,
      }]),
    } as unknown as Mp2RssProvider;

    await new IngestionScheduler(db, ingestion, mp2rss, mockSettings()).tick();

    expect(ingestion.syncSource).toHaveBeenCalledWith("source-1", true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("backs off due sources and records auth_required when precheck fails with 401", async () => {
    jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const clientQuery = jest.fn().mockResolvedValue({ rowCount: 1, rows: [] });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{
          id: "source-1",
          name: "公众号 A",
          poll_interval_sec: 1800,
          binding_id: "bind-1",
          provider_source_id: "2234567",
          last_success_at: null,
          provider_config: {},
        }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const ingestion = { syncSource: jest.fn() } as unknown as IngestionService;
    const mp2rss = {
      listSubscriptions: jest.fn().mockRejectedValue(new ProviderError("auth_required", "密钥失效", 401)),
    } as unknown as Mp2RssProvider;

    await new IngestionScheduler(db, ingestion, mp2rss, mockSettings()).tick();

    expect(ingestion.syncSource).not.toHaveBeenCalled();
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("SET status=$2"),
      [["bind-1"], "auth_required", "密钥失效"],
    );
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE sources"),
      [["source-1"], 21600],
    );
  });

  it("uses progressive backoff for transient precheck failures based on consecutive_failures", async () => {
    jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("INSERT INTO ingestion_cursors")) {
        return { rowCount: 1, rows: [{ consecutive_failures: 1 }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{
          id: "source-1",
          name: "公众号 A",
          binding_id: "bind-1",
          provider_source_id: "2234567",
          last_success_at: null,
          provider_config: {},
        }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const ingestion = { syncSource: jest.fn() } as unknown as IngestionService;
    const mp2rss = {
      listSubscriptions: jest.fn().mockRejectedValue(
        new ProviderError("transient", "请求 Mp2RSS 失败（已重试 3 次）：fetch failed (ECONNRESET)"),
      ),
    } as unknown as Mp2RssProvider;

    await new IngestionScheduler(db, ingestion, mp2rss, mockSettings()).tick();

    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE sources"),
      [["source-1"], 180],
    );
  });
});
