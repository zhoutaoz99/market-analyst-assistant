import { AuthAuditService } from "../src/auth/auth.audit.service";
import { PostgresService } from "../src/data/postgres.service";
import { ArticleSummaryService } from "../src/documents/article-summary.service";
import { DocumentIngestWriter } from "../src/documents/document-ingest-writer";
import { DocumentsService } from "../src/documents/documents.service";
import { WechatArticleFetcher } from "../src/fetchers/wechat/wechat-article-fetcher";
import { IngestionService } from "../src/ingestion/ingestion.service";
import { McpAuditService } from "../src/mcp/mcp-audit.service";
import { MCP_TOOL_BY_NAME } from "../src/mcp/mcp-tools";
import { McpRateLimiter } from "../src/mcp/mcp.rate-limit";
import {
  computeMcpCompleteNextPoll,
  computeMcpErrorBackoff,
  McpService,
} from "../src/mcp/mcp.service";
import { Mp2RssProvider } from "../src/providers/mp2rss.provider";
import { McpAuthContext } from "../src/service-tokens/service-tokens.types";
import { SettingsService } from "../src/settings/settings.service";

const AUTH: McpAuthContext = {
  tokenId: "stk_1",
  tenantId: "tnt_alpha",
  scopes: ["sources:read", "sources:profile", "sync:claim", "documents:write", "documents:read"],
  requestId: "req_1",
  ipAddress: "127.0.0.1",
};

function makeDeps(db: PostgresService) {
  const summaries = {
    generateAndStoreMany: jest.fn().mockResolvedValue({ ready: 1, failed: 0, stale: 0 }),
  } as unknown as ArticleSummaryService;
  const mcpAudit = { recordAsync: jest.fn() } as unknown as McpAuditService;
  const authAudit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthAuditService;
  const service = new McpService(
    db,
    new DocumentIngestWriter(),
    summaries,
    mcpAudit,
    authAudit,
    new McpRateLimiter(),
  );
  return { service, summaries, mcpAudit, authAudit };
}

describe("McpService P2 & P3 workflows", () => {
  it("computes exact backoff matrix for report_source_error and next_poll clamping for complete_source_sync", () => {
    expect(computeMcpErrorBackoff("rate_limited", 1, 100)).toEqual({ backoffSec: 300, bindingStatus: "rate_limited" });
    expect(computeMcpErrorBackoff("rate_limited", 1, 99999)).toEqual({ backoffSec: 7200, bindingStatus: "rate_limited" });
    expect(computeMcpErrorBackoff("rate_limited", 1, null)).toEqual({ backoffSec: 3600, bindingStatus: "rate_limited" });
    expect(computeMcpErrorBackoff("auth_required", 1)).toEqual({ backoffSec: 21600, bindingStatus: "auth_required" });
    expect(computeMcpErrorBackoff("blocked", 1)).toEqual({ backoffSec: 21600, bindingStatus: "degraded" });
    expect(computeMcpErrorBackoff("parse_failed", 1)).toEqual({ backoffSec: 1800, bindingStatus: "degraded" });
    expect(computeMcpErrorBackoff("parse_failed", 3)).toEqual({ backoffSec: 21600, bindingStatus: "degraded" });
    expect(computeMcpErrorBackoff("transient", 1)).toEqual({ backoffSec: 900, bindingStatus: "degraded" });
    expect(computeMcpErrorBackoff("transient", 2)).toEqual({ backoffSec: 1800, bindingStatus: "degraded" });
    expect(computeMcpErrorBackoff("transient", 10)).toEqual({ backoffSec: 21600, bindingStatus: "degraded" });

    const now = Date.parse("2026-12-02T10:00:00Z");
    const clampedLow = computeMcpCompleteNextPoll(1800, "success", "2026-12-02T10:00:10Z", now);
    expect(clampedLow.getTime()).toBe(now + 60_000);
    const clampedHigh = computeMcpCompleteNextPoll(1800, "success", "2026-12-05T10:00:00Z", now);
    expect(clampedHigh.getTime()).toBe(now + 86_400_000);
    const partial = computeMcpCompleteNextPoll(300, "partial", null, now);
    expect(partial.getTime()).toBe(now + 600_000);
  });

  it("claims due sources using FOR UPDATE OF s SKIP LOCKED and populates lease metadata", async () => {
    const clientQuery = jest.fn().mockResolvedValue({
      rowCount: 1,
      rows: [{
        lease_id: "lease_abc",
        source_id: "src_1",
        name: "食品伙伴网",
        platform: "web_site",
        lease_expires_at: new Date("2026-12-02T10:15:00Z"),
        last_success_at: null,
        provider_config: { site_url: "https://news.foodmate.net/", profile_status: "pending", profile_version: 1 },
        last_seen_published_at: null,
        last_successful_poll_at: null,
        consecutive_failures: 0,
      }],
    });
    const db = {
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: clientQuery })),
    } as unknown as PostgresService;
    const { service, mcpAudit } = makeDeps(db);

    const res = await service.callTool("claim_due_sources", { limit: 5, lease_seconds: 900 }, AUTH);
    expect(res.isError).toBe(false);
    expect(clientQuery.mock.calls[0][0]).toContain("FOR UPDATE OF s SKIP LOCKED");
    expect(clientQuery.mock.calls[0][0]).toContain("sync_lease_started_at = now()");
    expect(clientQuery.mock.calls[0][0]).toContain("sync_lease_created = 0");
    expect(res.structuredContent).toMatchObject({
      leases: [{
        lease_id: "lease_abc",
        source_id: "src_1",
        first_sync: true,
        profile_status: "pending",
      }],
    });
    expect(mcpAudit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({
      toolName: "claim_due_sources",
      status: "success",
      detail: { claimed: 1, source_ids: ["src_1"] },
    }));
  });

  it("enforces LEASE_TOTAL_EXCEEDED (60 min) and LEASE_EXPIRED on renew_lease", async () => {
    const startedOver50mAgo = new Date(Date.now() - 55 * 60_000);
    const activeUntil = new Date(Date.now() + 5 * 60_000);
    const expiredUntil = new Date(Date.now() - 60_000);

    const makeDb = (startedAt: Date, until: Date) => ({
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({
          query: jest.fn().mockResolvedValue({
            rowCount: 1,
            rows: [{
              source_id: "src_1",
              source_name: "食品伙伴网",
              platform: "web_site",
              source_enabled: true,
              tenant_enabled: true,
              poll_interval_sec: 1800,
              sync_lease_owner: "lease_1",
              sync_lease_started_at: startedAt,
              sync_lease_until: until,
              binding_id: "bnd_1",
              provider: "mcp",
              provider_source_id: "web:tnt_alpha:news.foodmate.net",
              binding_status: "active",
              provider_config: {},
            }],
          }),
        })),
    }) as unknown as PostgresService;

    // Exceeds 60 min total
    const overRes = await makeDeps(makeDb(startedOver50mAgo, activeUntil)).service.callTool(
      "renew_lease",
      { source_id: "src_1", lease_id: "lease_1", extend_seconds: 600 },
      AUTH,
    );
    expect(overRes.isError).toBe(true);
    expect(JSON.parse(overRes.content[0].text)).toMatchObject({ error_code: "LEASE_TOTAL_EXCEEDED" });

    // Expired lease
    const expRes = await makeDeps(makeDb(startedOver50mAgo, expiredUntil)).service.callTool(
      "renew_lease",
      { source_id: "src_1", lease_id: "lease_1", extend_seconds: 300 },
      AUTH,
    );
    expect(expRes.isError).toBe(true);
    expect(JSON.parse(expRes.content[0].text)).toMatchObject({ error_code: "LEASE_EXPIRED" });
  });

  it("filters candidate URLs via check_known_urls across tenant documents, receipts, and tombstones", async () => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("SELECT id FROM sources")) return { rowCount: 1, rows: [{ id: "src_1" }] };
        if (sql.includes("SELECT b.id AS binding_id")) return { rowCount: 1, rows: [{ binding_id: "bnd_1" }] };
        if (sql.includes("FROM documents")) {
          return { rowCount: 1, rows: [{ canonical_url: "https://news.foodmate.net/2026/12/1.html" }] };
        }
        if (sql.includes("FROM tenant_document_tombstones")) {
          return { rowCount: 1, rows: [{ canonical_url: "https://news.foodmate.net/2026/12/2.html" }] };
        }
        if (sql.includes("FROM provider_receipts")) {
          return { rowCount: 0, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      }),
    } as unknown as PostgresService;

    const { service } = makeDeps(db);
    const res = await service.callTool(
      "check_known_urls",
      {
        source_id: "src_1",
        urls: [
          "https://news.foodmate.net/2026/12/1.html?utm_source=rss",
          "https://news.foodmate.net/2026/12/2.html",
          "https://news.foodmate.net/2026/12/3.html",
          "https://news.foodmate.net/2026/12/3.html#section",
        ],
      },
      AUTH,
    );

    expect(res.isError).toBe(false);
    expect(res.structuredContent).toEqual({
      new_urls: [{
        url: "https://news.foodmate.net/2026/12/3.html",
        canonical_url: "https://news.foodmate.net/2026/12/3.html",
      }],
      existing_urls: ["https://news.foodmate.net/2026/12/1.html"],
      tombstoned_urls: ["https://news.foodmate.net/2026/12/2.html"],
      stats: { total: 3, new: 1, existing: 1, tombstoned: 1 },
    });
  });

  it("enforces version lock, PSL registrable domain checks, and manual skill protection in update_source_profile", async () => {
    const makeProfileDb = (providerConfig: Record<string, unknown>) => {
      const clientQuery = jest.fn(async (sql: string, _params?: unknown[]) => {
        if (sql.includes("FOR UPDATE OF s")) {
          return {
            rowCount: 1,
            rows: [{
              source_id: "src_1",
              source_name: "北京食安",
              platform: "web_site",
              source_enabled: true,
              tenant_enabled: true,
              poll_interval_sec: 1800,
              sync_lease_owner: "lease_1",
              sync_lease_started_at: new Date(),
              sync_lease_until: new Date(Date.now() + 600_000),
              binding_id: "bnd_1",
              provider: "mcp",
              provider_source_id: "web:tnt_alpha:scjgj.beijing.gov.cn",
              binding_status: "active",
              provider_config: providerConfig,
            }],
          };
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

    // 1. Version conflict
    const conflict = await makeDeps(
      makeProfileDb({ site_url: "https://scjgj.beijing.gov.cn/", profile_version: 2 }).db,
    ).service.callTool(
      "update_source_profile",
      { source_id: "src_1", lease_id: "lease_1", expected_version: 1, profile: { skill: "beijing" } },
      AUTH,
    );
    expect(conflict.isError).toBe(true);
    expect(JSON.parse(conflict.content[0].text)).toMatchObject({
      error_code: "PROFILE_VERSION_CONFLICT",
      details: { current_version: 2 },
    });

    // 2. Public suffix gov.cn in allowed_hosts -> HOST_NOT_ALLOWED
    const suffixRes = await makeDeps(
      makeProfileDb({ site_url: "https://scjgj.beijing.gov.cn/", profile_version: 1 }).db,
    ).service.callTool(
      "update_source_profile",
      { source_id: "src_1", lease_id: "lease_1", expected_version: 1, profile: { allowed_hosts: ["gov.cn"] } },
      AUTH,
    );
    expect(suffixRes.isError).toBe(true);
    expect(JSON.parse(suffixRes.content[0].text)).toMatchObject({ error_code: "HOST_NOT_ALLOWED" });

    // 3. Manual skill protection
    const manualRes = await makeDeps(
      makeProfileDb({
        site_url: "https://scjgj.beijing.gov.cn/",
        profile_version: 1,
        skill: "beijing-manual",
        skill_origin: "manual",
      }).db,
    ).service.callTool(
      "update_source_profile",
      { source_id: "src_1", lease_id: "lease_1", expected_version: 1, profile: { skill: "auto-override", skill_origin: "auto" } },
      AUTH,
    );
    expect(manualRes.isError).toBe(true);
    expect(JSON.parse(manualRes.content[0].text)).toMatchObject({ error_code: "INVALID_PROFILE" });

    // 4. Valid profile update ignores site_url overwrite and increments version
    const { db, clientQuery } = makeProfileDb({
      site_url: "https://news.foodmate.net/",
      profile_version: 1,
      profile_status: "pending",
    });
    const { service, authAudit } = makeDeps(db);
    const okRes = await service.callTool(
      "update_source_profile",
      {
        source_id: "src_1",
        lease_id: "lease_1",
        expected_version: 1,
        profile: {
          site_url: "https://evil.example.com/",
          site_name: "  食品伙伴网  ",
          skill: "foodmate",
          skill_version: "0.1.0",
          skill_origin: "auto",
          allowed_hosts: ["news.foodmate.net", "www.foodmate.net"],
          rss: { url: "https://news.foodmate.net/feed/rss.php?mid=21", item_limit: 50 },
        },
      },
      AUTH,
    );
    expect(okRes.isError).toBe(false);
    expect(okRes.structuredContent).toMatchObject({
      site_name: "食品伙伴网",
      profile_version: 2,
      profile_status: "ready",
    });
    const updateCall = clientQuery.mock.calls.find(([sql]) => String(sql).includes("UPDATE source_provider_bindings"));
    const savedCfg = JSON.parse(String(updateCall?.[1]?.[1]));
    expect(savedCfg.site_url).toBe("https://news.foodmate.net/");
    expect(savedCfg.site_name).toBe("食品伙伴网");
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE sources\n           SET name = $2"),
      ["src_1", "食品伙伴网"],
    );
    expect(authAudit.record).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "source_profile.updated",
      detail: expect.objectContaining({ site_name: "食品伙伴网" }),
    }));

    // 5. Clearing site_name resets sources.name back to hostname fallback
    const clearProfile = makeProfileDb({
      site_url: "https://news.foodmate.net/",
      site_name: "食品伙伴网",
      profile_version: 2,
      profile_status: "ready",
    });
    const clearRes = await makeDeps(clearProfile.db).service.callTool(
      "update_source_profile",
      {
        source_id: "src_1",
        lease_id: "lease_1",
        expected_version: 2,
        profile: { site_name: null },
      },
      AUTH,
    );
    expect(clearRes.isError).toBe(false);
    expect(clearRes.structuredContent).toMatchObject({ site_name: null, profile_version: 3 });
    expect(clearProfile.clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE sources\n           SET name = $2"),
      ["src_1", "news.foodmate.net"],
    );
  });

  it("ingests batch with partial isolation, auto-generates Markdown from sanitized HTML, respects tenant tombstones, and triggers async summary", async () => {
    const insertedDocs: unknown[][] = [];
    const clientQuery = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM tenant_document_tombstones")) {
        const url = String(params?.[1]);
        return url.includes("tombstoned") ? { rowCount: 1, rows: [{ "?column?": 1 }] } : { rowCount: 0, rows: [] };
      }
      if (sql.includes("FROM documents WHERE owner_tenant_id")) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes("INSERT INTO documents")) {
        insertedDocs.push(params ?? []);
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{
          source_id: "src_1",
          source_name: "食品伙伴网",
          platform: "web_site",
          source_enabled: true,
          tenant_enabled: true,
          poll_interval_sec: 1800,
          sync_lease_owner: "lease_1",
          sync_lease_started_at: new Date(),
          sync_lease_until: new Date(Date.now() + 600_000),
          binding_id: "bnd_1",
          provider: "mcp",
          provider_source_id: "web:tnt_alpha:news.foodmate.net",
          binding_status: "active",
          provider_config: {
            site_url: "https://news.foodmate.net/",
            allowed_hosts: ["news.foodmate.net", "foodmate.net"],
          },
        }],
      }),
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: clientQuery })),
    } as unknown as PostgresService;

    const { service, summaries } = makeDeps(db);
    const res = await service.callTool(
      "ingest_articles",
      {
        source_id: "src_1",
        lease_id: "lease_1",
        articles: [
          {
            external_id: "758445",
            url: "https://news.foodmate.net/2026/12/758445.html",
            title: "我国两家企业被列入FDA红名单",
            published_at: "2026-12-02T09:51:00+08:00",
            content_html: "<p onclick=\"alert(1)\">正文段落</p><script>evil()</script>",
            content_markdown: null,
          },
          {
            external_id: "758446",
            url: "https://news.foodmate.net/2026/12/tombstoned.html",
            title: "已删除文章",
            content_markdown: "不应重新入库",
          },
          {
            external_id: "758447",
            url: "https://evil.example.com/a.html",
            title: "跨域文章",
            content_markdown: "非法域名",
          },
          {
            external_id: "758448",
            url: "https://news.foodmate.net/2026/12/empty.html",
            title: "空正文",
            content_html: "   ",
            content_markdown: "",
          },
        ],
      },
      AUTH,
    );

    expect(res.isError).toBe(false);
    expect(res.structuredContent).toMatchObject({
      stats: { created: 1, updated: 0, duplicated: 0, ignored: 1, failed: 2 },
    });
    const results = (res.structuredContent as { results: Array<Record<string, unknown>> }).results;
    expect(results[0]).toMatchObject({ external_id: "758445", outcome: "created", content_version: 1 });
    expect(results[1]).toMatchObject({ external_id: "758446", outcome: "ignored" });
    expect(results[2]).toMatchObject({ external_id: "758447", outcome: "failed", reason: "HOST_NOT_ALLOWED" });
    expect(results[3]).toMatchObject({ external_id: "758448", outcome: "failed", reason: "EMPTY_CONTENT" });

    // Verify sanitized HTML + auto-generated Markdown + tenant owner_tenant_id
    expect(insertedDocs).toHaveLength(1);
    expect(insertedDocs[0][2]).toBe("tnt_alpha"); // owner_tenant_id
    expect(String(insertedDocs[0][8])).not.toContain("<script>");
    expect(String(insertedDocs[0][8])).not.toContain("onclick");
    expect(String(insertedDocs[0][9])).toContain("正文段落"); // auto-generated content_markdown

    expect(summaries.generateAndStoreMany).toHaveBeenCalledTimes(1);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("sync_lease_created = COALESCE(sync_lease_created, 0) + $2"),
      ["src_1", 1, "lease_1"],
    );
  });

  it("persists accumulated sync_lease_created into last_sync_created on complete_source_sync and resets on report_source_error", async () => {
    const completeClientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("FOR UPDATE OF s")) {
        return {
          rowCount: 1,
          rows: [{
            source_id: "src_1",
            source_name: "食品伙伴网",
            platform: "web_site",
            source_enabled: true,
            tenant_enabled: true,
            poll_interval_sec: 1800,
            sync_lease_owner: "lease_1",
            sync_lease_started_at: new Date(),
            sync_lease_until: new Date(Date.now() + 600_000),
            sync_lease_created: 7,
            binding_id: "bnd_1",
            provider: "mcp",
            provider_source_id: "web:tnt_alpha:news.foodmate.net",
            binding_status: "active",
            provider_config: {},
          }],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const completeDb = {
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: completeClientQuery })),
    } as unknown as PostgresService;

    const completeRes = await makeDeps(completeDb).service.callTool(
      "complete_source_sync",
      { source_id: "src_1", lease_id: "lease_1", status: "success" },
      AUTH,
    );
    expect(completeRes.isError).toBe(false);
    expect(completeClientQuery).toHaveBeenCalledWith(
      expect.stringContaining("sync_lease_created = 0"),
      expect.arrayContaining(["src_1"]),
    );
    expect(completeClientQuery).toHaveBeenCalledWith(
      expect.stringContaining("last_sync_created = $3"),
      ["bnd_1", null, 7],
    );

    const errClientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("FOR UPDATE OF s")) {
        return {
          rowCount: 1,
          rows: [{
            source_id: "src_1",
            source_name: "食品伙伴网",
            platform: "web_site",
            source_enabled: true,
            tenant_enabled: true,
            poll_interval_sec: 1800,
            sync_lease_owner: "lease_2",
            sync_lease_started_at: new Date(),
            sync_lease_until: new Date(Date.now() + 600_000),
            sync_lease_created: 3,
            binding_id: "bnd_1",
            provider: "mcp",
            provider_source_id: "web:tnt_alpha:news.foodmate.net",
            binding_status: "active",
            provider_config: {},
          }],
        };
      }
      if (sql.includes("INSERT INTO ingestion_cursors")) {
        return { rowCount: 1, rows: [{ consecutive_failures: 1 }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const errDb = {
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: errClientQuery })),
    } as unknown as PostgresService;

    const errRes = await makeDeps(errDb).service.callTool(
      "report_source_error",
      { source_id: "src_1", lease_id: "lease_2", kind: "transient", message: "timeout" },
      AUTH,
    );
    expect(errRes.isError).toBe(false);
    expect(errClientQuery).toHaveBeenCalledWith(
      expect.stringContaining("sync_lease_created = 0"),
      expect.arrayContaining(["src_1"]),
    );
    const errBindingUpdate = errClientQuery.mock.calls.find(([sql]) =>
      String(sql).includes("UPDATE source_provider_bindings"),
    );
    expect(String(errBindingUpdate?.[0])).not.toContain("last_sync_created");
  });

  it("writes tenant_document_tombstones when deleting a tenant-owned web_site document and queues MCP sources on manual sync", async () => {
    // 1. DocumentsService.delete for platform='web_site'
    const delClientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT d.id, d.source_id, d.title, d.canonical_url, d.owner_tenant_id")) {
        return {
          rowCount: 1,
          rows: [{
            id: "doc_web_1",
            source_id: "src_1",
            title: "食安动态",
            canonical_url: "https://news.foodmate.net/2026/12/758445.html",
            owner_tenant_id: "tnt_alpha",
            platform: "web_site",
          }],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const docsService = new DocumentsService(
      {
        transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
          cb({ query: delClientQuery })),
      } as unknown as PostgresService,
      {} as WechatArticleFetcher,
      {} as ArticleSummaryService,
    );
    await docsService.delete("tnt_alpha", "doc_web_1", "usr_1");
    expect(delClientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO tenant_document_tombstones"),
      ["tnt_alpha", "https://news.foodmate.net/2026/12/758445.html", "src_1", "doc_web_1"],
    );

    // 2. IngestionService.syncSource for provider='mcp'
    const syncDb = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("SELECT s.id AS source_id")) {
          return {
            rowCount: 1,
            rows: [{
              source_id: "src_mcp_1",
              source_name: "食品伙伴网",
              group_id: null,
              platform: "web_site",
              binding_id: "bnd_1",
              provider: "mcp",
              provider_source_id: "web:tnt_alpha:news.foodmate.net",
              has_documents: false,
            }],
          };
        }
        return { rowCount: 1, rows: [] };
      }),
    } as unknown as PostgresService;
    const ingestion = new IngestionService(
      syncDb,
      {} as ArticleSummaryService,
      {} as Mp2RssProvider,
      {} as SettingsService,
    );
    const syncResult = await ingestion.syncSource("src_mcp_1");
    expect(syncResult).toMatchObject({ sourceId: "src_mcp_1", status: "queued_for_mcp" });
  });

  it("exposes structured JSON Schema for update_source_profile, records INVALID_ARGUMENT audit message, and returns lease metadata on LEASE_MISMATCH", async () => {
    // 1. Structured JSON Schema inspection
    const spec = MCP_TOOL_BY_NAME.get("update_source_profile");
    const props = (spec?.jsonSchema.properties as Record<string, Record<string, unknown>>) ?? {};
    const profileProps = (props.profile?.properties as Record<string, Record<string, unknown>>) ?? {};
    expect(Object.keys(profileProps)).toEqual(expect.arrayContaining([
      "skill",
      "skill_version",
      "skill_origin",
      "allowed_hosts",
      "encoding",
      "strategy",
      "rss",
      "channels",
      "daily_archive",
      "detail",
      "rate_limit",
    ]));

    // 2. INVALID_ARGUMENT records detail.message in mcpAudit
    const noopDb = {} as unknown as PostgresService;
    const { service: argService, mcpAudit } = makeDeps(noopDb);
    const invalidRes = await argService.callTool(
      "update_source_profile",
      {
        source_id: "src_1",
        lease_id: "lease_1",
        expected_version: 1,
        profile: { strategy: ["web_fetch"] },
      },
      AUTH,
    );
    expect(invalidRes.isError).toBe(true);
    expect(JSON.parse(invalidRes.content[0].text)).toMatchObject({ error_code: "INVALID_ARGUMENT" });
    expect(mcpAudit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({
      toolName: "update_source_profile",
      status: "error",
      errorCode: "INVALID_ARGUMENT",
      detail: { message: expect.stringContaining("profile.strategy") },
    }));

    // 3. LEASE_MISMATCH returns lease_expires_at & retry_after_sec when held by another active lease
    const futureUntil = new Date(Date.now() + 240_000);
    const makeMismatchDb = (owner: string | null, until: Date | null) => ({
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({
          query: jest.fn().mockResolvedValue({
            rowCount: 1,
            rows: [{
              source_id: "src_1",
              source_name: "测试站点",
              platform: "web_site",
              source_enabled: true,
              tenant_enabled: true,
              poll_interval_sec: 1800,
              sync_lease_owner: owner,
              sync_lease_started_at: new Date(),
              sync_lease_until: until,
              binding_id: "bnd_1",
              provider: "mcp",
              provider_source_id: "web:tnt_alpha:example.com",
              binding_status: "active",
              provider_config: {},
            }],
          }),
        })),
    }) as unknown as PostgresService;

    const activeMismatch = await makeDeps(makeMismatchDb("lease_other", futureUntil)).service.callTool(
      "renew_lease",
      { source_id: "src_1", lease_id: "lease_stale", extend_seconds: 300 },
      AUTH,
    );
    expect(activeMismatch.isError).toBe(true);
    const activePayload = JSON.parse(activeMismatch.content[0].text);
    expect(activePayload).toMatchObject({
      error_code: "LEASE_MISMATCH",
      details: {
        source_id: "src_1",
        lease_active: true,
        lease_expires_at: futureUntil.toISOString(),
      },
    });
    expect(activePayload.details.retry_after_sec).toBeGreaterThan(0);

    const idleMismatch = await makeDeps(makeMismatchDb(null, null)).service.callTool(
      "renew_lease",
      { source_id: "src_1", lease_id: "lease_stale", extend_seconds: 300 },
      AUTH,
    );
    expect(idleMismatch.isError).toBe(true);
    expect(JSON.parse(idleMismatch.content[0].text)).toMatchObject({
      error_code: "LEASE_MISMATCH",
      details: { source_id: "src_1", lease_active: false },
    });
  });
});
