import { createHash } from "node:crypto";
import { PostgresService } from "../src/data/postgres.service";
import { DocumentsService } from "../src/documents/documents.service";
import { WechatArticleFetcher } from "../src/fetchers/wechat/wechat-article-fetcher";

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

describe("DocumentsService manual import", () => {
  it("creates a canonical document and outbox event without a provider binding", async () => {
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
    const service = new DocumentsService(db, fetcher);

    await expect(service.importWechatArticle(article.canonicalUrl)).resolves.toMatchObject({
      outcome: "created",
      fetch_method: "http",
      document: { title: article.title },
    });
    expect(fetcher.fetch).toHaveBeenCalledWith(article.canonicalUrl);
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO documents"),
      expect.arrayContaining(["source-1", article.title, article.canonicalUrl]),
    );
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO outbox_events"),
      expect.any(Array),
    );
    expect(clientQuery.mock.calls.some(([sql]) => String(sql).includes("provider_receipts"))).toBe(false);
  });

  it("returns duplicated and does not emit another event when content is unchanged", async () => {
    const contentHash = `sha256:${createHash("sha256")
      .update(`${article.title}\n${article.contentHtml}\n${article.contentMarkdown}`).digest("hex")}`;
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT id, name FROM sources")) {
        return { rowCount: 1, rows: [{ id: "source-1", name: "测试公众号" }] };
      }
      if (sql.includes("SELECT id, content_hash")) {
        return { rowCount: 1, rows: [{ id: "document-1", content_hash: contentHash, content_version: 1 }] };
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
    );

    await expect(service.importWechatArticle(article.canonicalUrl)).resolves.toMatchObject({
      outcome: "duplicated",
    });
    expect(clientQuery.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO documents"))).toBe(false);
    expect(clientQuery.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO outbox_events"))).toBe(false);
  });
});
