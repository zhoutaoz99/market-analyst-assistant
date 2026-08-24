import { NotFoundException } from "@nestjs/common";
import { PostgresService } from "../src/data/postgres.service";
import { RssProvider } from "../src/providers/rss.provider";
import { SourcesService } from "../src/sources/sources.service";

describe("SourcesService", () => {
  const rss = {} as RssProvider;

  it("uses a five-minute interval for new RSS subscriptions by default", async () => {
    const rssWithSource = {
      resolveSource: jest.fn().mockResolvedValue([{
        providerSourceId: "https://example.com/feed.xml",
        name: "Test feed",
      }]),
    } as unknown as RssProvider;
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "rss-source", poll_interval_sec: 300 }] })
      .mockResolvedValue({ rowCount: 1, rows: [] });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) => callback({ query: clientQuery })),
    } as unknown as PostgresService;

    await expect(new SourcesService(db, rssWithSource).createRssSource({
      feedUrl: "https://example.com/feed.xml",
    })).resolves.toEqual(expect.objectContaining({ poll_interval_sec: 300 }));
    expect(clientQuery.mock.calls[0][1][5]).toBe(300);
  });

  it("deletes an RSS source and its local documents", async () => {
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT id, name FROM sources")) return { rowCount: 1, rows: [{ id: "source-1", name: "测试公众号" }] };
      if (sql.includes("SELECT count(*)")) return { rowCount: 1, rows: [{ count: "3" }] };
      return { rowCount: 1, rows: [] };
    });
    const db = {
      query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [{ id: "source-1", name: "测试公众号", provider: "rss", provider_source_id: "https://example.com/feed.xml" }] }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) => callback({ query: clientQuery })),
    } as unknown as PostgresService;

    await expect(new SourcesService(db, rss).deleteSource("source-1")).resolves.toEqual({
      deleted: true, id: "source-1", name: "测试公众号", deleted_documents: 3, provider_deleted: true,
    });
    expect(clientQuery).toHaveBeenCalledWith("DELETE FROM sources WHERE id=$1", ["source-1"]);
  });

  it("returns not found when deleting a missing source", async () => {
    const db = { query: jest.fn().mockResolvedValue({ rowCount: 0, rows: [] }) } as unknown as PostgresService;
    await expect(new SourcesService(db, rss).deleteSource("missing")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("lists RSS subscriptions separately from public-account sources", async () => {
    const rows = [{
      id: "rss-source", provider: "rss", provider_source_id: "https://example.com/all.xml",
      source_count: 2, document_count: 5,
    }];
    const db = { query: jest.fn().mockResolvedValue({ rowCount: 1, rows }) } as unknown as PostgresService;

    await expect(new SourcesService(db, rss).listRssSources()).resolves.toEqual(rows);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("s.canonical_key LIKE 'rss_feed:%'"));
  });
});
