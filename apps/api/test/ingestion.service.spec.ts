import { ConflictException } from "@nestjs/common";
import { IngestionService } from "../src/ingestion/ingestion.service";
import { ArticleSummaryService } from "../src/documents/article-summary.service";
import { PostgresService } from "../src/data/postgres.service";
import { RssProvider } from "../src/providers/rss.provider";
import { ProviderListOptions } from "../src/providers/provider.types";

describe("IngestionService", () => {
  const summaries = { generateAndStoreMany: jest.fn().mockResolvedValue({ ready: 0, failed: 0, stale: 0 }) } as unknown as ArticleSummaryService;

  it("marks sync tasks interrupted by an API restart as degraded", async () => {
    const db = { query: jest.fn().mockResolvedValue({ rowCount: 2, rows: [] }) } as unknown as PostgresService;
    const service = new IngestionService(db, summaries, {} as RssProvider);
    await service.onApplicationBootstrap();
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("provider_config ? 'sync_started_at'"));
  });

  it("rejects a second sync for the same RSS source while the first is running", async () => {
    let releaseFetch!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFetch = resolve; });
    const binding = {
      source_id: "source-1", source_name: "测试公众号", platform: "wechat_mp", poll_interval_sec: 3600,
      binding_id: "binding-1", provider: "rss", provider_source_id: "https://example.com/feed.xml",
      provider_status: "active", last_success_at: new Date(), has_documents: true,
    };
    const db = {
      query: jest.fn(async (sql: string) => sql.includes("SELECT s.id AS source_id")
        ? { rowCount: 1, rows: [binding] }
        : { rowCount: 1, rows: [] }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }) })),
    } as unknown as PostgresService;
    const rss = {
      listLatest: jest.fn(async (_sourceId: string, _limit: number, options?: ProviderListOptions) => {
        options?.onProgress?.({ completed: 0, total: 2 });
        await gate;
        options?.onProgress?.({ completed: 2, total: 2 });
        return { documents: [], refreshStatus: "completed" as const };
      }),
    } as unknown as RssProvider;
    const service = new IngestionService(db, summaries, rss);
    const onProgress = jest.fn();

    const first = service.syncSource("source-1", true, onProgress);
    await Promise.resolve();
    await expect(service.syncSource("source-1")).rejects.toBeInstanceOf(ConflictException);
    releaseFetch();
    await expect(first).resolves.toMatchObject({ status: "success" });
    expect(onProgress.mock.calls.map(([progress]) => progress.stage)).toEqual([
      "discovering", "fetching", "fetching", "ingesting", "summarizing",
    ]);
  });

  it("resolves an aggregate item to a source keyed by item author", async () => {
    const db = {} as PostgresService;
    const service = new IngestionService(db, summaries, {} as RssProvider);
    const client = {
      query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [{ id: "source-from-author" }] }),
    };

    const sourceId = await (service as any).resolveDocumentSource(
      client,
      {
        source_id: "aggregate-source", source_name: "聚合订阅", group_id: "group-1",
        platform: "wechat_mp", poll_interval_sec: 3600,
      },
      {
        sourceIdentifier: "account-from-item-author",
        sourceName: "公众号名称",
      },
    );

    expect(sourceId).toBe("source-from-author");
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("ON CONFLICT (canonical_key)"),
      expect.arrayContaining(["公众号名称", "wechat_mp:account-from-item-author"]),
    );
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("name=EXCLUDED.name"),
      expect.any(Array),
    );
  });
});
