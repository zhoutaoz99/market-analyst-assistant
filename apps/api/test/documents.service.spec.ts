import { createHash } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { PostgresService } from "../src/data/postgres.service";
import { ArticleSummaryService } from "../src/documents/article-summary.service";
import { DocumentsService } from "../src/documents/documents.service";
import { WechatArticleFetcher } from "../src/fetchers/wechat/wechat-article-fetcher";

const TENANT_A = "tnt_alpha";

const article = {
  canonicalUrl: "https://mp.weixin.qq.com/s/Import_1",
  title: "手动导入测试文章",
  sourceName: "测试公众号",
  sourceIdentifier: "MzImportTest",
  author: "测试公众号",
  publishedAt: new Date("2026-08-20T02:00:00.000Z"),
  contentHtml: "<p style=\"color: red\">这是手动导入测试文章的正文。</p>",
  contentMarkdown: "这是手动导入测试文章的正文，包含行业动态、市场变化和企业信息。",
  fetchMethod: "http" as const,
};

describe("DocumentsService multi-tenant manual import & isolation", () => {
  const summaries = {
    generateAndStore: jest.fn().mockResolvedValue("ready"),
  } as unknown as ArticleSummaryService;

  it("imports a batch with partial failures and preserves input order", async () => {
    const service = new DocumentsService(
      {} as PostgresService,
      {} as WechatArticleFetcher,
      summaries,
    );
    jest.spyOn(service, "importWechatArticle")
      .mockResolvedValueOnce({ outcome: "created" } as never)
      .mockRejectedValueOnce(new BadRequestException("无效链接"))
      .mockResolvedValueOnce({ outcome: "duplicated" } as never);

    await expect(service.importWechatArticles(TENANT_A, ["url-1", "url-2", "url-3"])).resolves.toEqual({
      total: 3,
      succeeded: 2,
      failed: 1,
      results: [
        { url: "url-1", success: true, outcome: "created" },
        { url: "url-2", success: false, status_code: 400, error: "无效链接" },
        { url: "url-3", success: true, outcome: "duplicated" },
      ],
    });
  });

  it("creates a tenant-owned document and links source to tenant_sources", async () => {
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT id, name FROM sources")) {
        return { rowCount: 1, rows: [{ id: "source-1", name: "测试公众号" }] };
      }
      if (sql.includes("SELECT id, content_hash")) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "document-1", title: article.title, source_name: article.sourceName }],
      }),
    } as unknown as PostgresService;
    const fetcher = { fetch: jest.fn().mockResolvedValue(article) } as unknown as WechatArticleFetcher;
    const service = new DocumentsService(db, fetcher, summaries);

    await expect(service.importWechatArticle(TENANT_A, article.canonicalUrl, "usr_1")).resolves.toMatchObject({
      outcome: "created",
      fetch_method: "http",
      document: { title: article.title },
    });
    expect(fetcher.fetch).toHaveBeenCalledWith(article.canonicalUrl);
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO tenant_sources"),
      expect.arrayContaining([TENANT_A, "source-1"]),
    );
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO documents"),
      expect.arrayContaining(["source-1", TENANT_A, article.title, article.canonicalUrl]),
    );
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO outbox_events"),
      expect.any(Array),
    );
  });

  it("returns duplicated and does not emit another event when private content is unchanged", async () => {
    const contentHash = `sha256:${createHash("sha256")
      .update(`${article.title}\n${article.contentHtml}\n${article.contentMarkdown}`).digest("hex")}`;
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT id, name FROM sources")) {
        return { rowCount: 1, rows: [{ id: "source-1", name: "测试公众号" }] };
      }
      if (sql.includes("WHERE owner_tenant_id=$1")) {
        return {
          rowCount: 1,
          rows: [{ id: "document-1", content_hash: contentHash, content_version: 1, summary_status: "ready", summary_content_version: 1 }],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ id: "document-1", title: article.title, source_name: article.sourceName }],
      }),
    } as unknown as PostgresService;
    const service = new DocumentsService(
      db,
      { fetch: jest.fn().mockResolvedValue(article) } as unknown as WechatArticleFetcher,
      summaries,
    );

    await expect(service.importWechatArticle(TENANT_A, article.canonicalUrl)).resolves.toMatchObject({
      outcome: "duplicated",
    });
    expect(clientQuery.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO documents"))).toBe(false);
    expect(clientQuery.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO outbox_events"))).toBe(false);
  });

  it("physically deletes tenant-owned documents without touching other tenants", async () => {
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT d.id, d.source_id, d.title, d.canonical_url, d.owner_tenant_id")) {
        return {
          rowCount: 1,
          rows: [{
            id: "document-1",
            source_id: "source-1",
            title: article.title,
            canonical_url: article.canonicalUrl,
            owner_tenant_id: TENANT_A,
          }],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const service = new DocumentsService(
      db,
      { fetch: jest.fn() } as unknown as WechatArticleFetcher,
      summaries,
    );

    await expect(service.delete(TENANT_A, "document-1", "usr_1")).resolves.toEqual({
      deleted: true,
      id: "document-1",
      title: article.title,
      mode: "deleted",
    });
    expect(clientQuery).toHaveBeenCalledWith(
      "DELETE FROM documents WHERE id = $1 AND owner_tenant_id = $2",
      ["document-1", TENANT_A],
    );
  });

  it("hides shared documents via tenant_document_exclusions instead of deleting globally (ADR-1)", async () => {
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT d.id, d.source_id, d.title, d.canonical_url, d.owner_tenant_id")) {
        return {
          rowCount: 1,
          rows: [{
            id: "doc-shared-1",
            source_id: "source-1",
            title: article.title,
            canonical_url: article.canonicalUrl,
            owner_tenant_id: null,
          }],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (callback: (client: { query: jest.Mock }) => Promise<unknown>) =>
        callback({ query: clientQuery })),
    } as unknown as PostgresService;
    const service = new DocumentsService(
      db,
      { fetch: jest.fn() } as unknown as WechatArticleFetcher,
      summaries,
    );

    await expect(service.delete(TENANT_A, "doc-shared-1", "usr_1")).resolves.toEqual({
      deleted: true,
      id: "doc-shared-1",
      title: article.title,
      mode: "excluded",
    });
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO tenant_document_exclusions"),
      [TENANT_A, "doc-shared-1", "usr_1"],
    );
    expect(clientQuery.mock.calls.some(([sql]) => String(sql).includes("DELETE FROM documents"))).toBe(false);
  });

  it("returns a single source timeline scoped to the tenant", async () => {
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ id: "source-1", name: "测试公众号", document_count: 2 }],
        })
        .mockResolvedValueOnce({
          rowCount: 2,
          rows: [
            { id: "document-2", title: "较新文章", summary_status: "ready" },
            { id: "document-1", title: "较早文章", summary_status: "ready" },
          ],
        }),
    } as unknown as PostgresService;
    const service = new DocumentsService(
      db,
      { fetch: jest.fn() } as unknown as WechatArticleFetcher,
      summaries,
    );

    await expect(service.timeline(TENANT_A, "source-1", { limit: 20, offset: 0 })).resolves.toMatchObject({
      source: { id: "source-1", name: "测试公众号" },
      total: 2,
      items: [{ id: "document-2" }, { id: "document-1" }],
      next_cursor: null,
    });
    expect(db.query).toHaveBeenLastCalledWith(
      expect.stringContaining("ORDER BY COALESCE(d.published_at, d.first_seen_at) DESC"),
      [TENANT_A, "source-1", 20, 0],
    );
  });

  it("filters tenant document list by group_id and summary_status when provided", async () => {
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "document-1", summary_status: "ready" }] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ count: "1" }] }),
    } as unknown as PostgresService;
    const service = new DocumentsService(
      db,
      { fetch: jest.fn() } as unknown as WechatArticleFetcher,
      summaries,
    );

    await expect(service.list(TENANT_A, {
      group_id: "group-1",
      summary_status: "ready",
      limit: 20,
      offset: 0,
    })).resolves.toMatchObject({
      total: 1,
      items: [{ id: "document-1", summary_status: "ready" }],
    });
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("d.summary_status=$3"),
      [TENANT_A, "group-1", "ready", 20, 0],
    );
  });
});
