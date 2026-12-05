import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { PostgresService } from "../src/data/postgres.service";
import { Mp2RssProvider } from "../src/providers/mp2rss.provider";
import { SettingsService } from "../src/settings/settings.service";
import { DEFAULT_MP2RSS_POLL_INTERVAL_SEC, SourcesService } from "../src/sources/sources.service";

const TENANT_A = "tnt_alpha";

function mockSettings(pollIntervalSec = DEFAULT_MP2RSS_POLL_INTERVAL_SEC) {
  return {
    get: jest.fn().mockResolvedValue({
      baseUrl: "https://mp2rss.bugcode.dev",
      feedKey: "test-key",
      pollIntervalSec,
    }),
  } as unknown as SettingsService;
}

describe("SourcesService", () => {
  const emptyMp2Rss = {} as Mp2RssProvider;

  it("creates a new Mp2RSS source with global poll interval and registers tenant binding", async () => {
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
      if (sql.includes("SELECT id FROM tenant_sources")) return { rowCount: 0, rows: [] };
      if (sql.includes("INSERT INTO sources")) {
        return { rowCount: 1, rows: [{ id: "src_1", name: "半导体行业观察", poll_interval_sec: 3600 }] };
      }
      if (sql.includes("INSERT INTO tenant_sources")) {
        return { rowCount: 1, rows: [{ id: "tsrc_1", group_id: null, enabled: true, priority: 100 }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;

    const result = await new SourcesService(db, mp2rss, mockSettings(3600)).createMp2RssSource(TENANT_A, {
      articleUrl: "https://mp.weixin.qq.com/s/test-article",
    });

    expect(result).toMatchObject({
      id: "src_1",
      provider: "mp2rss",
      provider_source_id: "2234567",
      poll_interval_sec: 3600,
      action: "created",
    });
    const insertSourceCall = clientQuery.mock.calls.find(([sql]) => (sql as string).includes("INSERT INTO sources"));
    expect(insertSourceCall?.[1]).toEqual(expect.arrayContaining(["mp2rss:2234567", 3600]));
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO tenant_sources"),
      expect.arrayContaining([TENANT_A, "src_1"]),
    );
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

    const clientQuery = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("FROM sources s")) return { rowCount: 1, rows: [{ id: "src_manual_1" }] };
      if (sql.includes("FROM source_provider_bindings")) return { rowCount: 0, rows: [] };
      if (sql.includes("SELECT id FROM tenant_sources")) return { rowCount: 0, rows: [] };
      if (sql.includes("UPDATE sources")) {
        return { rowCount: 1, rows: [{ id: "src_manual_1", name: "晚点 LatePost", poll_interval_sec: 1800 }] };
      }
      if (sql.includes("INSERT INTO tenant_sources")) {
        return { rowCount: 1, rows: [{ id: "tsrc_2", group_id: null, enabled: true, priority: 100 }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;

    const result = await new SourcesService(db, mp2rss, mockSettings()).createMp2RssSource(TENANT_A, {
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

  it("throws conflict when adding an already-subscribed source in the same tenant", async () => {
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
    const clientQuery = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("FROM source_provider_bindings")) {
        return { rowCount: 1, rows: [{ binding_id: "bind_1", source_id: "src_1" }] };
      }
      if (sql.includes("UPDATE sources")) {
        return { rowCount: 1, rows: [{ id: "src_1", name: "已存在公众号" }] };
      }
      if (sql.includes("SELECT id FROM tenant_sources")) {
        return { rowCount: 1, rows: [{ id: "tsrc_existing" }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;

    await expect(new SourcesService(db, mp2rss, mockSettings()).createMp2RssSource(TENANT_A, {
      articleUrl: "https://mp.weixin.qq.com/s/dup",
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it("syncs remote Mp2RSS subscriptions into tenant_sources and counts created, linked, and updated", async () => {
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
      if (sql.includes("SELECT id FROM tenant_sources")) {
        if (params?.[1] === "src_1") return { rowCount: 1, rows: [{ id: "tsrc_1" }] };
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes("UPDATE sources") && params?.[0] === "src_1") {
        return { rowCount: 1, rows: [{ id: "src_1" }] };
      }
      if (sql.includes("UPDATE sources") && params?.[0] === "src_2") {
        return { rowCount: 1, rows: [{ id: "src_2" }] };
      }
      if (sql.includes("INSERT INTO sources")) {
        return { rowCount: 1, rows: [{ id: "src_3" }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;

    await expect(new SourcesService(db, mp2rss, mockSettings(900)).syncMp2RssSubscriptions(TENANT_A)).resolves.toEqual({
      total: 3,
      created: 1,
      linked: 1,
      updated: 1,
    });
    const insertCall = clientQuery.mock.calls.find(([sql]) => (sql as string).includes("INSERT INTO sources"));
    expect(insertCall?.[1]).toEqual(expect.arrayContaining(["mp2rss:3", 900]));
  });

  it("unsubscribes from Mp2RSS only when the last subscribed tenant deletes the source (ADR-1)", async () => {
    const mp2rss = {
      unsubscribe: jest.fn().mockResolvedValue(undefined),
    } as unknown as Mp2RssProvider;
    const clientQuery = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("SELECT id FROM tenant_sources")) return { rowCount: 1, rows: [{ id: "tsrc_1" }] };
      if (sql.includes("FROM documents d")) return { rowCount: 1, rows: [{ count: "3" }] };
      if (sql.includes("FROM tenant_sources WHERE source_id")) return { rowCount: 1, rows: [{ count: 0 }] };
      if (sql.includes("FROM documents WHERE source_id")) return { rowCount: 1, rows: [{ count: 0 }] };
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

    await expect(new SourcesService(db, mp2rss, mockSettings()).deleteSource(TENANT_A, "source-1")).resolves.toEqual({
      deleted: true,
      id: "source-1",
      name: "测试公众号",
      deleted_documents: 3,
      provider_deleted: true,
    });
    expect(mp2rss.unsubscribe).toHaveBeenCalledWith("2234567");
    expect(clientQuery).toHaveBeenCalledWith("DELETE FROM sources WHERE id = $1", ["source-1"]);
  });

  it("keeps global source and skips Mp2RSS unsubscribe when another tenant still subscribes", async () => {
    const mp2rss = {
      unsubscribe: jest.fn().mockResolvedValue(undefined),
    } as unknown as Mp2RssProvider;
    const clientQuery = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("SELECT id FROM tenant_sources")) return { rowCount: 1, rows: [{ id: "tsrc_1" }] };
      if (sql.includes("FROM documents d")) return { rowCount: 1, rows: [{ count: "5" }] };
      if (sql.includes("FROM tenant_sources WHERE source_id")) return { rowCount: 1, rows: [{ count: 1 }] };
      if (sql.includes("FROM documents WHERE source_id")) return { rowCount: 1, rows: [{ count: 0 }] };
      return { rowCount: 1, rows: [] };
    });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "source-shared", name: "共享公众号", provider: "mp2rss", provider_source_id: "999" }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;

    await expect(new SourcesService(db, mp2rss, mockSettings()).deleteSource(TENANT_A, "source-shared")).resolves.toEqual({
      deleted: true,
      id: "source-shared",
      name: "共享公众号",
      deleted_documents: 5,
      provider_deleted: false,
    });
    expect(mp2rss.unsubscribe).not.toHaveBeenCalled();
    expect(clientQuery).not.toHaveBeenCalledWith("DELETE FROM sources WHERE id = $1", ["source-shared"]);
  });

  it("deletes a manual source without calling Mp2RSS unsubscribe", async () => {
    const mp2rss = { unsubscribe: jest.fn() } as unknown as Mp2RssProvider;
    const clientQuery = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("SELECT id FROM tenant_sources")) return { rowCount: 1, rows: [{ id: "tsrc_2" }] };
      if (sql.includes("FROM documents d")) return { rowCount: 1, rows: [{ count: "1" }] };
      if (sql.includes("FROM tenant_sources WHERE source_id")) return { rowCount: 1, rows: [{ count: 0 }] };
      if (sql.includes("FROM documents WHERE source_id")) return { rowCount: 1, rows: [{ count: 0 }] };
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

    await expect(new SourcesService(db, mp2rss, mockSettings()).deleteSource(TENANT_A, "source-2")).resolves.toEqual({
      deleted: true,
      id: "source-2",
      name: "手动号",
      deleted_documents: 1,
      provider_deleted: null,
    });
    expect(mp2rss.unsubscribe).not.toHaveBeenCalled();
  });

  it("returns not found when deleting a source not owned by the tenant", async () => {
    const db = { query: jest.fn().mockResolvedValue({ rowCount: 0, rows: [] }) } as unknown as PostgresService;
    await expect(new SourcesService(db, emptyMp2Rss, mockSettings()).deleteSource(TENANT_A, "missing")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("includes last_sync_created and projects active MCP sync_active_at window to syncing when listing tenant sources", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "src_1", name: "食品伙伴网", last_sync_created: 5, provider_status: "syncing" }],
      }),
    } as unknown as PostgresService;

    const rows = await new SourcesService(db, emptyMp2Rss, mockSettings()).listSources(TENANT_A);

    const [sql, params] = (db.query as jest.Mock).mock.calls[0];
    expect(String(sql)).toContain("b.last_sync_created");
    expect(String(sql)).toContain("b.sync_active_at > now() - interval '30 minutes'");
    expect(String(sql)).toContain("THEN 'syncing'");
    expect(String(sql)).toContain("ELSE COALESCE(b.status, 'manual')");
    expect(params).toEqual([TENANT_A, null]);
    expect(rows).toEqual([{ id: "src_1", name: "食品伙伴网", last_sync_created: 5, provider_status: "syncing" }]);
  });

  it("resets an exclusive MCP source's documents, receipts, tombstones, cursor, and optionally its site profile", async () => {
    const runReset = async (resetProfile: boolean, aliasName: string | null = null) => {
      const clientQuery = jest.fn(async (sql: string, _params?: unknown[]) => {
        if (sql.includes("FOR UPDATE OF ts, s")) {
          return {
            rowCount: 1,
            rows: [{
              id: "src_mcp_1",
              name: aliasName ?? "食品伙伴网",
              alias_name: aliasName,
              platform: "web_site",
              binding_id: "bnd_mcp_1",
              provider: "mcp",
              binding_status: "degraded",
              provider_config: {
                site_url: "https://news.foodmate.net/",
                site_name: "食品伙伴网",
                allowed_hosts: ["news.foodmate.net", "foodmate.net", "extra.foodmate.net"],
                profile_version: 3,
                profile_status: "ready",
                skill: "foodmate",
                skill_version: "0.2.0",
                skill_origin: "auto",
                channels: [{ key: "news", list_url: "https://news.foodmate.net/" }],
              },
            }],
          };
        }
        if (sql.includes("FROM documents d")) return { rowCount: 1, rows: [{ count: "12" }] };
        if (sql.includes("FROM tenant_sources WHERE source_id = $1 AND tenant_id <> $2")) {
          return { rowCount: 1, rows: [{ count: 0 }] };
        }
        return { rowCount: 1, rows: [] };
      });
      const db = {
        transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
          cb({ query: clientQuery })),
      } as unknown as PostgresService;

      const result = await new SourcesService(db, emptyMp2Rss, mockSettings()).resetSource(
        TENANT_A,
        "src_mcp_1",
        { resetProfile },
        "usr_1",
      );
      return { result, clientQuery };
    };

    // 1. Default reset (keep site profile)
    const kept = await runReset(false);
    expect(kept.result).toEqual({
      reset: true,
      id: "src_mcp_1",
      name: "食品伙伴网",
      cleared_documents: 12,
      reset_sync_state: true,
      reset_profile: false,
      shared_with_other_tenants: false,
    });
    expect(kept.clientQuery).toHaveBeenCalledWith(
      "DELETE FROM documents WHERE source_id = $2 AND owner_tenant_id = $1",
      [TENANT_A, "src_mcp_1"],
    );
    expect(kept.clientQuery).toHaveBeenCalledWith(
      "DELETE FROM tenant_document_tombstones WHERE tenant_id = $1 AND source_id = $2",
      [TENANT_A, "src_mcp_1"],
    );
    expect(kept.clientQuery).toHaveBeenCalledWith(
      "DELETE FROM provider_receipts WHERE binding_id = $1",
      ["bnd_mcp_1"],
    );
    expect(kept.clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("next_poll_at = now()"),
      ["src_mcp_1"],
    );
    expect(kept.clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE ingestion_cursors"),
      ["bnd_mcp_1"],
    );
    const keepBindingUpdate = kept.clientQuery.mock.calls.find(([sql]) =>
      String(sql).includes("UPDATE source_provider_bindings"),
    );
    expect(String(keepBindingUpdate?.[0])).toContain("last_sync_created = NULL");
    expect(String(keepBindingUpdate?.[0])).toContain("sync_active_at = NULL");
    expect(String(keepBindingUpdate?.[0])).not.toContain("provider_config = $2");

    // 2. Reset with resetProfile=true (no manual alias -> resets auto-discovered site_name & sources.name to hostname)
    const wiped = await runReset(true);
    expect(wiped.result).toMatchObject({
      reset: true,
      name: "news.foodmate.net",
      reset_sync_state: true,
      reset_profile: true,
    });
    const wipeBindingUpdate = wiped.clientQuery.mock.calls.find(([sql]) =>
      String(sql).includes("UPDATE source_provider_bindings"),
    );
    expect(String(wipeBindingUpdate?.[0])).toContain("sync_active_at = NULL");
    const savedProfile = JSON.parse(String(wipeBindingUpdate?.[1]?.[1]));
    expect(savedProfile).toMatchObject({
      site_url: "https://news.foodmate.net/",
      site_name: null,
      allowed_hosts: ["news.foodmate.net", "foodmate.net"],
      profile_version: 4,
      profile_status: "pending",
      skill: null,
      channels: [],
    });
    expect(wiped.clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE sources\n                 SET name = $2"),
      ["src_mcp_1", "news.foodmate.net"],
    );

    // 3. Reset with resetProfile=true & manual alias -> preserves manual alias
    const wipedAliased = await runReset(true, "我的食安站");
    expect(wipedAliased.result).toMatchObject({
      reset: true,
      name: "我的食安站",
      reset_profile: true,
    });
    const aliasedBindingUpdate = wipedAliased.clientQuery.mock.calls.find(([sql]) =>
      String(sql).includes("UPDATE source_provider_bindings"),
    );
    expect(JSON.parse(String(aliasedBindingUpdate?.[1]?.[1])).site_name).toBe("我的食安站");
  });

  it("strips mp_last_article_at on exclusive Mp2RSS reset and isolates shared Mp2RSS sources (ADR-1)", async () => {
    const makeDb = (otherTenants: number, bindingStatus = "active") => {
      const clientQuery = jest.fn(async (sql: string, _params?: unknown[]) => {
        if (sql.includes("FOR UPDATE OF ts, s")) {
          return {
            rowCount: 1,
            rows: [{
              id: "src_mp_1",
              name: "行业深读",
              platform: "wechat_mp",
              binding_id: "bnd_mp_1",
              provider: "mp2rss",
              binding_status: bindingStatus,
              provider_config: { mp_id: 123, mp_last_article_at: 1776854096000 },
            }],
          };
        }
        if (sql.includes("FROM documents d")) return { rowCount: 1, rows: [{ count: "8" }] };
        if (sql.includes("FROM tenant_sources WHERE source_id = $1 AND tenant_id <> $2")) {
          return { rowCount: 1, rows: [{ count: otherTenants }] };
        }
        return { rowCount: 1, rows: [] };
      });
      return {
        db: {
          transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
            cb({ query: clientQuery })),
        } as unknown as PostgresService,
        clientQuery,
      };
    };

    // 1. Exclusive Mp2RSS
    const exclusive = makeDb(0);
    const res1 = await new SourcesService(exclusive.db, emptyMp2Rss, mockSettings()).resetSource(TENANT_A, "src_mp_1");
    expect(res1).toEqual({
      reset: true,
      id: "src_mp_1",
      name: "行业深读",
      cleared_documents: 8,
      reset_sync_state: true,
      reset_profile: false,
      shared_with_other_tenants: false,
    });
    expect(exclusive.clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("provider_config - 'mp_last_article_at' - 'sync_started_at'"),
      ["bnd_mp_1"],
    );
    expect(exclusive.clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("sync_active_at = NULL"),
      ["bnd_mp_1"],
    );

    // 2. Shared Mp2RSS -> tenant exclusions only, global binding/receipts untouched
    const shared = makeDb(1);
    const res2 = await new SourcesService(shared.db, emptyMp2Rss, mockSettings()).resetSource(
      TENANT_A,
      "src_mp_1",
      {},
      "usr_1",
    );
    expect(res2).toEqual({
      reset: true,
      id: "src_mp_1",
      name: "行业深读",
      cleared_documents: 8,
      reset_sync_state: false,
      reset_profile: false,
      shared_with_other_tenants: true,
    });
    expect(shared.clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO tenant_document_exclusions"),
      [TENANT_A, "src_mp_1", "usr_1"],
    );
    expect(shared.clientQuery).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE source_provider_bindings"),
      expect.anything(),
    );
    expect(shared.clientQuery).not.toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM provider_receipts"),
      expect.anything(),
    );

    // 3. Rejects Mp2RSS currently syncing
    const syncing = makeDb(0, "syncing");
    await expect(
      new SourcesService(syncing.db, emptyMp2Rss, mockSettings()).resetSource(TENANT_A, "src_mp_1"),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("returns not found when resetting a source not owned by the tenant", async () => {
    const db = {
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: jest.fn().mockResolvedValue({ rowCount: 0, rows: [] }) })),
    } as unknown as PostgresService;
    await expect(
      new SourcesService(db, emptyMp2Rss, mockSettings()).resetSource(TENANT_A, "missing"),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("batchResetSources deduplicates IDs, aggregates cleared documents/profiles, and isolates per-source failures", async () => {
    const service = new SourcesService({} as PostgresService, emptyMp2Rss, mockSettings());
    const resetSpy = jest.spyOn(service, "resetSource").mockImplementation(async (_tenantId, id, dto) => {
      if (id === "src_syncing") {
        throw new ConflictException("该公众号正在同步中，请等待本次同步完成后再清空");
      }
      return {
        reset: true as const,
        id,
        name: id === "src_web" ? "news.foodmate.net" : "行业深读",
        cleared_documents: id === "src_web" ? 10 : 5,
        reset_sync_state: true,
        reset_profile: id === "src_web" && Boolean(dto?.resetProfile),
        shared_with_other_tenants: false,
      };
    });

    const res = await service.batchResetSources(
      TENANT_A,
      { ids: ["src_web", "src_syncing", "src_web", "src_mp"], resetProfile: true },
      "usr_1",
    );

    expect(resetSpy).toHaveBeenCalledTimes(3);
    expect(res).toEqual({
      total: 3,
      succeeded: 2,
      failed: 1,
      cleared_documents: 15,
      reset_profile_count: 1,
      results: [
        {
          id: "src_web",
          ok: true,
          name: "news.foodmate.net",
          cleared_documents: 10,
          reset_sync_state: true,
          reset_profile: true,
          shared_with_other_tenants: false,
        },
        {
          id: "src_syncing",
          ok: false,
          error: "该公众号正在同步中，请等待本次同步完成后再清空",
        },
        {
          id: "src_mp",
          ok: true,
          name: "行业深读",
          cleared_documents: 5,
          reset_sync_state: true,
          reset_profile: false,
          shared_with_other_tenants: false,
        },
      ],
    });

    await expect(service.batchResetSources(TENANT_A, { ids: ["   "] })).rejects.toBeInstanceOf(BadRequestException);
  });

  it("batchDeleteSources deduplicates IDs, aggregates deleted counts, and isolates per-source failures", async () => {
    const service = new SourcesService({} as PostgresService, emptyMp2Rss, mockSettings());
    const delSpy = jest.spyOn(service, "deleteSource").mockImplementation(async (_tenantId, id) => {
      if (id === "src_missing") {
        throw new NotFoundException("公众号不存在");
      }
      return {
        deleted: true,
        id,
        name: id === "src_mp" ? "行业深读" : "食品伙伴网",
        deleted_documents: id === "src_mp" ? 7 : 3,
        provider_deleted: id === "src_mp" ? true : null,
      };
    });

    const res = await service.batchDeleteSources(TENANT_A, {
      ids: ["src_mp", "src_missing", "src_web", "src_mp"],
    });

    expect(delSpy).toHaveBeenCalledTimes(3);
    expect(res).toEqual({
      total: 3,
      succeeded: 2,
      failed: 1,
      deleted_documents: 10,
      provider_deleted_count: 1,
      results: [
        {
          id: "src_mp",
          ok: true,
          name: "行业深读",
          deleted_documents: 7,
          provider_deleted: true,
        },
        {
          id: "src_missing",
          ok: false,
          error: "公众号不存在",
        },
        {
          id: "src_web",
          ok: true,
          name: "食品伙伴网",
          deleted_documents: 3,
          provider_deleted: null,
        },
      ],
    });

    await expect(service.batchDeleteSources(TENANT_A, { ids: [] })).rejects.toBeInstanceOf(BadRequestException);
  });
});
