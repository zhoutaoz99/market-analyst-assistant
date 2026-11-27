import { ConflictException, NotFoundException } from "@nestjs/common";
import { PostgresService } from "../src/data/postgres.service";
import { Mp2RssProvider } from "../src/providers/mp2rss.provider";
import { DEFAULT_MP2RSS_POLL_INTERVAL_SEC, SourcesService } from "../src/sources/sources.service";

describe("SourcesService", () => {
  const emptyMp2Rss = {} as Mp2RssProvider;

  it("creates a new Mp2RSS source with default 30-minute interval and registers binding", async () => {
    const mp2rss = {
      subscribeByArticleUrl: jest.fn().mockResolvedValue({
        mpId: 2234567,
        mpName: "半导体行业观察",
        mpAvatarUrl: null,
        createdAt: new Date("2026-11-27T00:00:00Z"),
        mpLastArticleAt: null,
        mpLastArticleAtMs: null,
      }),
    } as unknown as Mp2RssProvider;

    const clientQuery = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("FROM source_provider_bindings")) return { rowCount: 0, rows: [] };
      if (sql.includes("FROM sources s")) return { rowCount: 0, rows: [] };
      if (sql.includes("INSERT INTO sources")) {
        return { rowCount: 1, rows: [{ id: "src_1", name: "半导体行业观察", poll_interval_sec: 1800 }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;

    const result = await new SourcesService(db, mp2rss).createMp2RssSource({
      articleUrl: "https://mp.weixin.qq.com/s/test-article",
    });

    expect(result).toMatchObject({
      id: "src_1",
      provider: "mp2rss",
      provider_source_id: "2234567",
      poll_interval_sec: DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
      action: "created",
    });
    const insertSourceCall = clientQuery.mock.calls.find(([sql]) => (sql as string).includes("INSERT INTO sources"));
    expect(insertSourceCall?.[1]).toEqual(expect.arrayContaining(["mp2rss:2234567", DEFAULT_MP2RSS_POLL_INTERVAL_SEC]));
  });

  it("links an existing manual source with the same name instead of creating a duplicate", async () => {
    const mp2rss = {
      subscribeByArticleUrl: jest.fn().mockResolvedValue({
        mpId: 9988,
        mpName: "晚点 LatePost",
        mpAvatarUrl: "https://img.example.test/avatar.png",
        createdAt: new Date(),
        mpLastArticleAt: null,
        mpLastArticleAtMs: null,
      }),
    } as unknown as Mp2RssProvider;

    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("FROM sources s")) return { rowCount: 1, rows: [{ id: "src_manual_1" }] };
      if (sql.includes("FROM source_provider_bindings")) return { rowCount: 0, rows: [] };
      if (sql.includes("UPDATE sources")) {
        return { rowCount: 1, rows: [{ id: "src_manual_1", name: "晚点 LatePost", poll_interval_sec: 1800 }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;

    const result = await new SourcesService(db, mp2rss).createMp2RssSource({
      articleUrl: "https://mp.weixin.qq.com/s/latepost",
    });

    expect(result).toMatchObject({
      id: "src_manual_1",
      provider: "mp2rss",
      provider_source_id: "9988",
      action: "linked",
    });
    expect(clientQuery).not.toHaveBeenCalledWith(expect.stringContaining("INSERT INTO sources"), expect.anything());
  });

  it("throws conflict when adding an already-bound Mp2RSS source", async () => {
    const mp2rss = {
      subscribeByArticleUrl: jest.fn().mockResolvedValue({
        mpId: 2234567,
        mpName: "已存在公众号",
        mpAvatarUrl: null,
        createdAt: new Date(),
        mpLastArticleAt: null,
        mpLastArticleAtMs: null,
      }),
    } as unknown as Mp2RssProvider;
    const clientQuery = jest.fn().mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ binding_id: "bind_1", source_id: "src_1" }],
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;

    await expect(new SourcesService(db, mp2rss).createMp2RssSource({
      articleUrl: "https://mp.weixin.qq.com/s/dup",
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it("syncs remote Mp2RSS subscriptions and counts created, linked, and updated", async () => {
    const mp2rss = {
      listSubscriptions: jest.fn().mockResolvedValue([
        { mpId: 1, mpName: "已绑定号", mpAvatarUrl: null, createdAt: null, mpLastArticleAt: null, mpLastArticleAtMs: null },
        { mpId: 2, mpName: "手动转订阅号", mpAvatarUrl: null, createdAt: null, mpLastArticleAt: null, mpLastArticleAtMs: null },
        { mpId: 3, mpName: "全新订阅号", mpAvatarUrl: null, createdAt: null, mpLastArticleAt: null, mpLastArticleAtMs: null },
      ]),
    } as unknown as Mp2RssProvider;

    const clientQuery = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM sources s")) {
        if (params?.[0] === "手动转订阅号") return { rowCount: 1, rows: [{ id: "src_2" }] };
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes("FROM source_provider_bindings")) {
        if (params?.[0] === "1") return { rowCount: 1, rows: [{ binding_id: "bind_1", source_id: "src_1" }] };
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes("RETURNING *")) return { rowCount: 1, rows: [{ id: "src_x" }] };
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;

    await expect(new SourcesService(db, mp2rss).syncMp2RssSubscriptions()).resolves.toEqual({
      total: 3,
      created: 1,
      linked: 1,
      updated: 1,
    });
  });

  it("unsubscribes from Mp2RSS before deleting a bound source and its local documents", async () => {
    const mp2rss = {
      unsubscribe: jest.fn().mockResolvedValue(undefined),
    } as unknown as Mp2RssProvider;
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT id, name FROM sources")) return { rowCount: 1, rows: [{ id: "source-1", name: "测试公众号" }] };
      if (sql.includes("SELECT count(*)")) return { rowCount: 1, rows: [{ count: "3" }] };
      return { rowCount: 1, rows: [] };
    });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "source-1", name: "测试公众号", provider: "mp2rss", provider_source_id: "2234567" }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;

    await expect(new SourcesService(db, mp2rss).deleteSource("source-1")).resolves.toEqual({
      deleted: true,
      id: "source-1",
      name: "测试公众号",
      deleted_documents: 3,
      provider_deleted: true,
    });
    expect(mp2rss.unsubscribe).toHaveBeenCalledWith("2234567");
    expect(clientQuery).toHaveBeenCalledWith("DELETE FROM sources WHERE id=$1", ["source-1"]);
  });

  it("deletes a manual source without calling Mp2RSS unsubscribe", async () => {
    const mp2rss = { unsubscribe: jest.fn() } as unknown as Mp2RssProvider;
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT id, name FROM sources")) return { rowCount: 1, rows: [{ id: "source-2", name: "手动号" }] };
      if (sql.includes("SELECT count(*)")) return { rowCount: 1, rows: [{ count: "1" }] };
      return { rowCount: 1, rows: [] };
    });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "source-2", name: "手动号", provider: null, provider_source_id: null }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;

    await expect(new SourcesService(db, mp2rss).deleteSource("source-2")).resolves.toEqual({
      deleted: true,
      id: "source-2",
      name: "手动号",
      deleted_documents: 1,
      provider_deleted: null,
    });
    expect(mp2rss.unsubscribe).not.toHaveBeenCalled();
  });

  it("returns not found when deleting a missing source", async () => {
    const db = { query: jest.fn().mockResolvedValue({ rowCount: 0, rows: [] }) } as unknown as PostgresService;
    await expect(new SourcesService(db, emptyMp2Rss).deleteSource("missing")).rejects.toBeInstanceOf(NotFoundException);
  });
});
