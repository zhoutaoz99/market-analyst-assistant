import { ConflictException } from "@nestjs/common";
import { ArticleSummaryService } from "../src/documents/article-summary.service";
import { PostgresService } from "../src/data/postgres.service";
import { computeBackoffSeconds, IngestionService } from "../src/ingestion/ingestion.service";
import { Mp2RssProvider } from "../src/providers/mp2rss.provider";
import { ProviderError, ProviderListOptions } from "../src/providers/provider.types";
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

describe("IngestionService", () => {
  const summaries = {
    generateAndStoreMany: jest.fn().mockResolvedValue({ ready: 1, failed: 0, stale: 0 }),
  } as unknown as ArticleSummaryService;

  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it("marks sync tasks interrupted by an API restart as degraded", async () => {
    const db = { query: jest.fn().mockResolvedValue({ rowCount: 2, rows: [] }) } as unknown as PostgresService;
    const service = new IngestionService(db, summaries, {} as Mp2RssProvider, mockSettings());

    await service.onApplicationBootstrap();

    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("provider_config ? 'sync_started_at'"));
  });

  it("rejects a second sync for the same Mp2RSS source while the first is running", async () => {
    let releaseFetch!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFetch = resolve; });
    const binding = {
      source_id: "source-1", source_name: "测试公众号", group_id: null, platform: "wechat_mp",
      poll_interval_sec: 1800, binding_id: "binding-1", provider: "mp2rss",
      provider_source_id: "2234567", has_documents: false,
    };
    const db = {
      query: jest.fn(async (sql: string) => sql.includes("SELECT s.id AS source_id")
        ? { rowCount: 1, rows: [binding] }
        : { rowCount: 1, rows: [] }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }) })),
    } as unknown as PostgresService;
    const mp2rss = {
      listLatest: jest.fn(async (_sourceId: string, _limit: number, options?: ProviderListOptions) => {
        options?.onProgress?.({ completed: 0, total: 0 });
        await gate;
        return { documents: [], refreshStatus: "completed" as const };
      }),
    } as unknown as Mp2RssProvider;
    const service = new IngestionService(db, summaries, mp2rss, mockSettings());
    const onProgress = jest.fn();

    const first = service.syncSource("source-1", true, onProgress);
    await Promise.resolve();
    await expect(service.syncSource("source-1")).rejects.toBeInstanceOf(ConflictException);
    releaseFetch();
    await expect(first).resolves.toMatchObject({ status: "success", discovered: 0 });
    expect(onProgress.mock.calls.map(([progress]) => progress.stage)).toEqual([
      "discovering", "fetching", "ingesting", "summarizing",
    ]);
  });

  it("ingests Mp2RSS markdown directly under the bound source, strips images, and merges metadata", async () => {
    const binding = {
      source_id: "source-1", source_name: "行业深读", group_id: "grp-1", platform: "wechat_mp",
      poll_interval_sec: 1800, binding_id: "binding-1", provider: "mp2rss",
      provider_source_id: "2234567", has_documents: false,
    };
    const clientQuery = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("FROM document_tombstones")) return { rowCount: 0, rows: [] };
      if (sql.includes("FROM documents WHERE canonical_url")) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [] };
    });
    const db = {
      query: jest.fn(async (sql: string) => sql.includes("SELECT s.id AS source_id")
        ? { rowCount: 1, rows: [binding] }
        : { rowCount: 1, rows: [] }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const mp2rss = {
      listLatest: jest.fn().mockResolvedValue({
        documents: [{
          providerItemId: "art-1",
          providerSourceId: "2234567",
          title: "芯片产能最新进展",
          url: "https://mp.weixin.qq.com/s/chip1",
          publishedAt: new Date("2026-11-27T08:00:00Z"),
          contentHtml: "",
          contentMarkdown: "正文第一段\n\n![封面](https://mmbiz.qpic.cn/1.jpg)\n\n正文第二段",
          metadata: { mp2rss_summary: "原生摘要", cover_image_url: "https://mmbiz.qpic.cn/cover.jpg" },
          raw: { mp_id: 2234567, article_id: "art-1" },
        }],
        refreshStatus: "completed",
      }),
    } as unknown as Mp2RssProvider;

    jest.spyOn(Math, "random").mockReturnValue(0);
    const service = new IngestionService(db, summaries, mp2rss, mockSettings(900));
    const result = await service.syncSource("source-1");

    expect(result).toMatchObject({ status: "success", discovered: 1, created: 1, summarized: 1 });
    const updateBindingCall = clientQuery.mock.calls.find(([sql]) =>
      (sql as string).includes("UPDATE source_provider_bindings SET status=$2"),
    );
    expect(updateBindingCall?.[0]).toContain("last_sync_created=$4");
    expect(updateBindingCall?.[1]).toEqual(["binding-1", "active", null, 1]);
    const updateSourceCall = clientQuery.mock.calls.find(([sql]) => (sql as string).includes("UPDATE sources SET poll_interval_sec"));
    expect(updateSourceCall?.[1]).toEqual(["source-1", 900, new Date("2026-11-27T08:00:00Z"), 900]);
    const insertDocCall = clientQuery.mock.calls.find(([sql]) => sql.includes("INSERT INTO documents"));
    const insertParams = insertDocCall?.[1] ?? [];
    expect(insertParams[1]).toBe("source-1");
    expect(insertParams[4]).toBe("行业深读");
    expect(insertParams[7]).toBe("");
    expect(insertParams[8]).toBe("正文第一段\n\n正文第二段");
    expect(insertParams[10]).toBe("ready");
    expect(JSON.parse(insertParams[11] as string)).toMatchObject({
      mp2rss_summary: "原生摘要",
      cover_image_url: "https://mmbiz.qpic.cn/cover.jpg",
    });
  });

  it("uses Retry-After backoff for 429, 6-hour backoff for 403/404, and progressive backoff for transient failures", () => {
    expect(computeBackoffSeconds(new ProviderError("rate_limited", "limit", 429, 300))).toBe(300);
    expect(computeBackoffSeconds(new ProviderError("rate_limited", "limit", 429, 10))).toBe(60);
    expect(computeBackoffSeconds(new ProviderError("rate_limited", "limit", 429))).toBe(7200);
    expect(computeBackoffSeconds(new ProviderError("auth_required", "expired", 403))).toBe(21600);
    expect(computeBackoffSeconds(new ProviderError("invalid_response", "unsubscribed", 404))).toBe(21600);
    expect(computeBackoffSeconds(new ProviderError("transient", "timeout", 503), 1)).toBe(180);
    expect(computeBackoffSeconds(new ProviderError("transient", "timeout", 503), 2)).toBe(600);
    expect(computeBackoffSeconds(new ProviderError("transient", "timeout", 503), 3)).toBe(900);
    expect(computeBackoffSeconds(new ProviderError("transient", "timeout", 503), 5)).toBe(900);
  });
});
