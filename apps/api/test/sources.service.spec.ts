import { NotFoundException } from "@nestjs/common";
import { PostgresService } from "../src/data/postgres.service";
import { WeRssProvider } from "../src/providers/werss.provider";
import { SourcesService } from "../src/sources/sources.service";

describe("SourcesService deletion", () => {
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
