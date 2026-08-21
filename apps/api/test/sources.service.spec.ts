import { ConflictException, NotFoundException } from "@nestjs/common";
import { PostgresService } from "../src/data/postgres.service";
import { WeRssProvider } from "../src/providers/werss.provider";
import { SourcesService } from "../src/sources/sources.service";

describe("SourcesService", () => {
  it("upgrades a manual source to a WeRSS subscription without replacing the source", async () => {
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT id, name FROM sources")) {
        return { rowCount: 1, rows: [{ id: "source-1", name: "测试公众号" }] };
      }
      if (sql.includes("SELECT source_id FROM source_provider_bindings")) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes("UPDATE sources SET enabled=true")) {
        return { rowCount: 1, rows: [{ id: "source-1", name: "测试公众号", group_id: "group-1" }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "source-1", name: "测试公众号", has_binding: false }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const werss = {
      registerSource: jest.fn().mockResolvedValue("MP_WXS_1"),
    } as unknown as WeRssProvider;
    const service = new SourcesService(db, werss);

    await expect(service.bindWeRss("source-1", {
      providerSourceId: "search-result-1",
      description: "公众号介绍",
    })).resolves.toMatchObject({
      id: "source-1",
      group_id: "group-1",
      provider: "werss",
      provider_source_id: "MP_WXS_1",
      provider_status: "syncing",
      upgraded_from_manual: true,
    });
    expect(werss.registerSource).toHaveBeenCalledWith({
      providerSourceId: "search-result-1",
      name: "测试公众号",
      description: "公众号介绍",
    });
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO source_provider_bindings"),
      [expect.stringMatching(/^bind_/), "source-1", "MP_WXS_1"],
    );
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO ingestion_cursors"),
      [expect.stringMatching(/^bind_/)],
    );
  });

  it("does not register another provider when the source already has a binding", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "source-1", name: "测试公众号", has_binding: true }],
      }),
    } as unknown as PostgresService;
    const werss = { registerSource: jest.fn() } as unknown as WeRssProvider;
    const service = new SourcesService(db, werss);

    await expect(service.bindWeRss("source-1", {
      providerSourceId: "search-result-1",
    })).rejects.toBeInstanceOf(ConflictException);
    expect(werss.registerSource).not.toHaveBeenCalled();
  });

  it("deletes a source and reports the number of cascade-deleted documents", async () => {
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT id, name FROM sources")) {
        return { rowCount: 1, rows: [{ id: "source-1", name: "测试公众号" }] };
      }
      if (sql.includes("SELECT count(*)")) {
        return { rowCount: 1, rows: [{ count: "3" }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{
          id: "source-1",
          name: "测试公众号",
          provider: "werss",
          provider_source_id: "MP_WXS_1",
        }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const werss = { unregisterSource: jest.fn().mockResolvedValue(undefined) } as unknown as WeRssProvider;
    const service = new SourcesService(db, werss);

    await expect(service.deleteSource("source-1")).resolves.toEqual({
      deleted: true,
      id: "source-1",
      name: "测试公众号",
      deleted_documents: 3,
      provider_deleted: true,
      provider_warning: undefined,
    });
    expect(werss.unregisterSource).toHaveBeenCalledWith("MP_WXS_1");
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM outbox_events"),
      ["source-1"],
    );
    expect(clientQuery).toHaveBeenCalledWith("DELETE FROM sources WHERE id=$1", ["source-1"]);
  });

  it("returns not found when deleting a missing source", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
    } as unknown as PostgresService;
    const service = new SourcesService(db, {} as WeRssProvider);

    await expect(service.deleteSource("missing")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("still deletes the local source when WeRSS is temporarily unavailable", async () => {
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT id, name FROM sources")) {
        return { rowCount: 1, rows: [{ id: "source-1", name: "测试公众号" }] };
      }
      if (sql.includes("SELECT count(*)")) return { rowCount: 1, rows: [{ count: "0" }] };
      return { rowCount: 1, rows: [] };
    });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{
          id: "source-1",
          name: "测试公众号",
          provider: "werss",
          provider_source_id: "MP_WXS_1",
        }],
      }),
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const werss = {
      unregisterSource: jest.fn().mockRejectedValue(new Error("连接失败")),
    } as unknown as WeRssProvider;
    const service = new SourcesService(db, werss);

    await expect(service.deleteSource("source-1")).resolves.toMatchObject({
      deleted: true,
      provider_deleted: false,
      provider_warning: "WeRSS 取消订阅失败：连接失败",
    });
    expect(clientQuery).toHaveBeenCalledWith("DELETE FROM sources WHERE id=$1", ["source-1"]);
  });
});
