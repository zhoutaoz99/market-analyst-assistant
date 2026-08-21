import { ConflictException } from "@nestjs/common";
import { IngestionService } from "../src/ingestion/ingestion.service";
import { PostgresService } from "../src/data/postgres.service";
import { ProviderError } from "../src/providers/provider.types";
import { WeRssProvider } from "../src/providers/werss.provider";

describe("IngestionService", () => {
  it("marks sync tasks interrupted by an API restart as degraded", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({ rowCount: 2, rows: [] }),
    } as unknown as PostgresService;
    const service = new IngestionService(db, {} as WeRssProvider);

    await service.onApplicationBootstrap();

    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("provider_config ? 'sync_started_at'"));
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("status='degraded'"));
  });

  it("rejects a second sync for the same source while the first one is running", async () => {
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => { releaseFetch = resolve; });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{
          source_id: "source-1",
          source_name: "测试公众号",
          platform: "wechat_mp",
          poll_interval_sec: 3600,
          binding_id: "binding-1",
          provider: "werss",
          provider_source_id: "MP_WXS_1",
          provider_status: "active",
          last_success_at: new Date(),
          has_documents: true,
        }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }) })),
    } as unknown as PostgresService;
    const werss = {
      listLatest: jest.fn(async () => {
        await fetchGate;
        return { documents: [], refreshStatus: "completed" as const };
      }),
    } as unknown as WeRssProvider;
    const service = new IngestionService(db, werss);

    const first = service.syncSource("source-1");
    await Promise.resolve();

    await expect(service.syncSource("source-1")).rejects.toBeInstanceOf(ConflictException);
    releaseFetch();
    await expect(first).resolves.toMatchObject({ status: "success" });
    expect(werss.listLatest).toHaveBeenCalledTimes(1);
  });

  it("allows only one WeRSS refresh across different sources", async () => {
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => { releaseFetch = resolve; });
    const db = {
      query: jest.fn(async (_sql: string, params: unknown[]) => ({
        rowCount: 1,
        rows: [{
          source_id: params[0],
          source_name: `公众号-${params[0]}`,
          platform: "wechat_mp",
          poll_interval_sec: 3600,
          binding_id: `binding-${params[0]}`,
          provider: "werss",
          provider_source_id: `MP_WXS_${params[0]}`,
          provider_status: "active",
          last_success_at: new Date(),
          has_documents: true,
        }],
      })),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }) })),
    } as unknown as PostgresService;
    const werss = {
      listLatest: jest.fn(async () => {
        await fetchGate;
        return { documents: [], refreshStatus: "completed" as const };
      }),
    } as unknown as WeRssProvider;
    const service = new IngestionService(db, werss);

    const first = service.syncSource("source-1");
    await Promise.resolve();
    await Promise.resolve();

    await expect(service.syncSource("source-2")).rejects.toBeInstanceOf(ConflictException);
    releaseFetch();
    await first;
    expect(werss.listLatest).toHaveBeenCalledTimes(1);
  });

  it("maps the one-month history range to seven WeRSS pages", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{
          source_id: "source-1",
          source_name: "测试公众号",
          platform: "wechat_mp",
          poll_interval_sec: 3600,
          binding_id: "binding-1",
          provider: "werss",
          provider_source_id: "MP_WXS_1",
          provider_status: "active",
          last_success_at: new Date(),
          has_documents: true,
        }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }) })),
    } as unknown as PostgresService;
    const werss = {
      listHistory: jest.fn().mockResolvedValue({ documents: [], refreshStatus: "completed" as const }),
    } as unknown as WeRssProvider;
    const service = new IngestionService(db, werss);
    const before = Date.now();

    await expect(service.syncHistory("source-1", "month")).resolves.toMatchObject({
      status: "success",
      range: "month",
    });

    expect(werss.listHistory).toHaveBeenCalledWith(
      "MP_WXS_1",
      expect.any(Date),
      7,
    );
    const since = (werss.listHistory as jest.Mock).mock.calls[0][1] as Date;
    expect(since.getTime()).toBeGreaterThanOrEqual(before - 30 * 24 * 60 * 60 * 1000 - 50);
    expect(since.getTime()).toBeLessThanOrEqual(Date.now() - 30 * 24 * 60 * 60 * 1000 + 50);
  });

  it("keeps a deleted article ignored on later provider syncs", async () => {
    const binding = {
      source_id: "source-1",
      source_name: "测试公众号",
      platform: "wechat_mp",
      poll_interval_sec: 3600,
      binding_id: "binding-1",
      provider: "werss",
      provider_source_id: "MP_WXS_1",
      provider_status: "active",
      last_success_at: new Date(),
      has_documents: true,
    };
    const clientQuery = jest.fn(async (sql: string) => sql.includes("SELECT 1 FROM document_tombstones")
      ? { rowCount: 1, rows: [{ "?column?": 1 }] }
      : { rowCount: 1, rows: [] });
    const db = {
      query: jest.fn(async (sql: string) => sql.includes("SELECT s.id AS source_id")
        ? { rowCount: 1, rows: [binding] }
        : { rowCount: 1, rows: [] }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const werss = {
      listLatest: jest.fn().mockResolvedValue({
        refreshStatus: "completed" as const,
        documents: [{
          providerItemId: "article-1",
          providerSourceId: "MP_WXS_1",
          title: "已删除文章",
          url: "https://mp.weixin.qq.com/s/deleted-article",
          contentHtml: "<p>不会重新入库</p>",
          contentMarkdown: "不会重新入库",
          raw: {},
        }],
      }),
    } as unknown as WeRssProvider;
    const service = new IngestionService(db, werss);

    await expect(service.syncSource("source-1")).resolves.toMatchObject({
      status: "success",
      discovered: 1,
      created: 0,
      updated: 0,
      duplicated: 0,
      ignored: 1,
    });
    expect(clientQuery.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO documents"))).toBe(false);
    expect(clientQuery.mock.calls.some(([sql]) => String(sql).includes("provider_receipts"))).toBe(false);
  });

  it("maps a no-content result to degraded with a 15-minute retry", async () => {
    const binding = {
      source_id: "source-1",
      source_name: "测试公众号",
      platform: "wechat_mp",
      poll_interval_sec: 3600,
      binding_id: "binding-1",
      provider: "werss",
      provider_source_id: "MP_WXS_1",
      provider_status: "active",
      last_success_at: new Date(),
      has_documents: false,
    };
    const clientQuery = jest.fn().mockResolvedValue({ rowCount: 1, rows: [] });
    const db = {
      query: jest.fn(async (sql: string) => sql.includes("SELECT s.id AS source_id")
        ? { rowCount: 1, rows: [binding] }
        : { rowCount: 1, rows: [] }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const werss = {
      listLatest: jest.fn().mockRejectedValue(new ProviderError("no_content", "缓存仍无文章")),
    } as unknown as WeRssProvider;
    const service = new IngestionService(db, werss);

    await expect(service.syncSource("source-1")).rejects.toMatchObject({ kind: "no_content" });

    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE source_provider_bindings SET status=$2"),
      ["binding-1", "degraded", "缓存仍无文章"],
    );
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE sources SET next_poll_at"),
      ["source-1", 900],
    );
  });
});
