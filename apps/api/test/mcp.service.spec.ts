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

  it("lists due sources with due_only=true as pure read-only without lease fields or sync_active_at writes", async () => {
    const db = {
      query: jest.fn(async () => ({
        rowCount: 1,
        rows: [{
          source_id: "src_1",
          name: "食品伙伴网",
          platform: "web_site",
          group_id: null,
          enabled: true,
          poll_interval_sec: 1800,
          next_poll_at: new Date("2026-12-02T10:00:00Z"),
          last_document_at: null,
          binding_status: "active",
          last_success_at: null,
          provider: "mcp",
          provider_source_id: "web:tnt_alpha:news.foodmate.net",
          provider_config: { site_url: "https://news.foodmate.net/", profile_status: "pending", profile_version: 1 },
          last_seen_published_at: null,
          last_successful_poll_at: null,
          consecutive_failures: 0,
        }],
      })),
    } as unknown as PostgresService;
    const { service, mcpAudit } = makeDeps(db);

    const res = await service.callTool("list_sources", { due_only: true, limit: 5 }, AUTH);
    expect(res.isError).toBe(false);
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("s.next_poll_at <= now()"),
      ["tnt_alpha", 6, 0],
    );
    expect(
      (db.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes("sync_active_at")),
    ).toBe(false);
    expect(res.structuredContent).toMatchObject({
      sources: [{
        source_id: "src_1",
        first_sync: true,
        profile_status: "pending",
        provider_config: {
          site_url: "https://news.foodmate.net/",
          profile_status: "pending",
          profile_version: 1,
        },
        cursor: {
          last_seen_published_at: null,
          last_successful_poll_at: null,
          consecutive_failures: 0,
        },
      }],
    });
    const firstSource = (res.structuredContent as { sources: Array<Record<string, unknown>> }).sources[0];
    expect(firstSource).not.toHaveProperty("lease");
    expect(mcpAudit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({
      toolName: "list_sources",
      status: "success",
      detail: { count: 1, source_ids: ["src_1"] },
    }));

    // Inventory list_sources (without due_only) is also pure read-only
    (db.query as jest.Mock).mockClear();
    const invRes = await service.callTool("list_sources", { enabled: true, limit: 20 }, AUTH);
    expect(invRes.isError).toBe(false);
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(
      (db.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes("sync_active_at")),
    ).toBe(false);
  });

  it("explicitly starts batch MCP sync via start_source_sync preserving input order, classifying NOT_LINKED/DISABLED/NOT_MCP, and enforcing sync:claim scope", async () => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("FROM tenant_sources ts")) {
          return {
            rowCount: 5,
            rows: [
              { source_id: "src_a", source_enabled: true, binding_id: "bnd_a", provider: "mcp", binding_enabled: true },
              { source_id: "src_b", source_enabled: true, binding_id: "bnd_b", provider: "mcp", binding_enabled: true },
              { source_id: "src_disabled_src", source_enabled: false, binding_id: "bnd_ds", provider: "mcp", binding_enabled: true },
              { source_id: "src_disabled_bnd", source_enabled: true, binding_id: "bnd_db", provider: "mcp", binding_enabled: false },
              { source_id: "src_mp", source_enabled: true, binding_id: "bnd_mp", provider: "mp2rss", binding_enabled: true },
            ],
          };
        }
        if (sql.includes("UPDATE source_provider_bindings")) {
          // Intentionally return reversed order from SQL RETURNING to verify input-order preservation
          return {
            rowCount: 2,
            rows: [{ source_id: "src_b" }, { source_id: "src_a" }],
          };
        }
        return { rowCount: 0, rows: [] };
      }),
    } as unknown as PostgresService;
    const { service, mcpAudit } = makeDeps(db);

    const res = await service.callTool(
      "start_source_sync",
      {
        source_ids: [
          "src_a",
          "src_missing",
          "src_b",
          "src_a",
          "src_disabled_src",
          "src_disabled_bnd",
          "src_mp",
        ],
      },
      AUTH,
    );
    expect(res.isError).toBe(false);
    expect(res.structuredContent).toEqual({
      started: ["src_a", "src_b"],
      skipped: [
        { source_id: "src_missing", reason: "NOT_LINKED" },
        { source_id: "src_disabled_src", reason: "DISABLED" },
        { source_id: "src_disabled_bnd", reason: "DISABLED" },
        { source_id: "src_mp", reason: "NOT_MCP" },
      ],
    });
    const updateCall = (db.query as jest.Mock).mock.calls.find(([sql]) =>
      String(sql).includes("UPDATE source_provider_bindings"),
    );
    expect(updateCall).toBeDefined();
    expect(String(updateCall?.[0])).toContain("SET sync_active_at = now()");
    expect(String(updateCall?.[0])).not.toContain("next_poll_at");
    expect(String(updateCall?.[0])).not.toContain("status =");
    expect(updateCall?.[1]).toEqual([["bnd_a", "bnd_b"]]);
    expect(mcpAudit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({
      toolName: "start_source_sync",
      status: "success",
      detail: {
        started: ["src_a", "src_b"],
        skipped: [
          { source_id: "src_missing", reason: "NOT_LINKED" },
          { source_id: "src_disabled_src", reason: "DISABLED" },
          { source_id: "src_disabled_bnd", reason: "DISABLED" },
          { source_id: "src_mp", reason: "NOT_MCP" },
        ],
      },
    }));

    // All-invalid input returns structured started: [] + skipped without running UPDATE
    const emptyDb = {
      query: jest.fn(async () => ({ rowCount: 0, rows: [] })),
    } as unknown as PostgresService;
    const allSkippedRes = await makeDeps(emptyDb).service.callTool(
      "start_source_sync",
      { source_ids: ["src_unknown"] },
      AUTH,
    );
    expect(allSkippedRes.isError).toBe(false);
    expect(allSkippedRes.structuredContent).toEqual({
      started: [],
      skipped: [{ source_id: "src_unknown", reason: "NOT_LINKED" }],
    });
    expect(emptyDb.query).toHaveBeenCalledTimes(1);

    // DB failure surfaces retryable INTERNAL error
    const errDb = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("UPDATE source_provider_bindings")) {
          throw new Error("db connection lost");
        }
        return {
          rowCount: 1,
          rows: [{ source_id: "src_a", source_enabled: true, binding_id: "bnd_a", provider: "mcp", binding_enabled: true }],
        };
      }),
    } as unknown as PostgresService;
    const failRes = await makeDeps(errDb).service.callTool(
      "start_source_sync",
      { source_ids: ["src_a"] },
      AUTH,
    );
    expect(failRes.isError).toBe(true);
    expect(JSON.parse(failRes.content[0].text)).toMatchObject({
      error_code: "INTERNAL",
      retryable: true,
    });

    // Requires sync:claim scope
    const deniedRes = await makeDeps(db).service.callTool(
      "start_source_sync",
      { source_ids: ["src_a"] },
      { ...AUTH, scopes: ["sources:read"] },
    );
    expect(deniedRes.isError).toBe(true);
    expect(JSON.parse(deniedRes.content[0].text)).toMatchObject({
      error_code: "AUTH_SCOPE_DENIED",
    });
  });

  it("removes legacy claim_due_sources and renew_lease tools", async () => {
    const { service } = makeDeps({} as unknown as PostgresService);
    const claimRes = await service.callTool("claim_due_sources", { limit: 5 }, AUTH);
    expect(claimRes.isError).toBe(true);
    expect(JSON.parse(claimRes.content[0].text)).toMatchObject({ error_code: "INVALID_ARGUMENT" });

    const renewRes = await service.callTool("renew_lease", { source_id: "src_1" }, AUTH);
    expect(renewRes.isError).toBe(true);
    expect(JSON.parse(renewRes.content[0].text)).toMatchObject({ error_code: "INVALID_ARGUMENT" });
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
    expect(
      (db.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes("sync_active_at")),
    ).toBe(false);
  });

  it("does not mark sync_active_at on read-only get_source diagnostics", async () => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("SELECT id FROM sources")) return { rowCount: 1, rows: [{ id: "src_1" }] };
        return {
          rowCount: 1,
          rows: [{
            source_id: "src_1",
            name: "食品伙伴网",
            platform: "web_site",
            enabled: true,
            poll_interval_sec: 1800,
            next_poll_at: new Date("2026-12-02T10:00:00Z"),
            provider: "mcp",
            provider_source_id: "web:tnt_alpha:news.foodmate.net",
            binding_status: "active",
            last_success_at: null,
            last_error: null,
            last_error_at: null,
            provider_config: { site_url: "https://news.foodmate.net/" },
            last_seen_published_at: null,
            last_successful_poll_at: null,
            consecutive_failures: 0,
            document_count: 0,
            last_7d_document_count: 0,
          }],
        };
      }),
    } as unknown as PostgresService;

    const res = await makeDeps(db).service.callTool("get_source", { source_id: "src_1" }, AUTH);
    expect(res.isError).toBe(false);
    expect(
      (db.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes("sync_active_at")),
    ).toBe(false);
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
      { source_id: "src_1", expected_version: 1, profile: { skill: "beijing" } },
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
      { source_id: "src_1", expected_version: 1, profile: { allowed_hosts: ["gov.cn"] } },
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
      { source_id: "src_1", expected_version: 1, profile: { skill: "auto-override", skill_origin: "auto" } },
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
    expect(String(updateCall?.[0])).not.toContain("sync_active_at");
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
    expect(
      (db.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes("sync_active_at")),
    ).toBe(false);
  });

  it("persists last_sync_created from documents or stats on complete_source_sync and updates backoff on report_source_error without leases", async () => {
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
            binding_id: "bnd_1",
            provider: "mcp",
            provider_source_id: "web:tnt_alpha:news.foodmate.net",
            binding_status: "active",
            last_success_at: new Date("2026-12-02T09:00:00Z"),
            provider_config: {},
          }],
        };
      }
      if (sql.includes("SELECT count(*)::int AS cnt")) {
        return { rowCount: 1, rows: [{ cnt: 7 }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const completeDb = {
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: completeClientQuery })),
    } as unknown as PostgresService;

    const completeRes = await makeDeps(completeDb).service.callTool(
      "complete_source_sync",
      { source_id: "src_1", status: "success" },
      AUTH,
    );
    expect(completeRes.isError).toBe(false);
    expect(completeRes.structuredContent).not.toHaveProperty("lease_released");
    expect(completeClientQuery).toHaveBeenCalledWith(
      expect.stringContaining("last_sync_created = $3"),
      ["bnd_1", null, 7],
    );
    expect(completeClientQuery).toHaveBeenCalledWith(
      expect.stringContaining("sync_active_at = NULL"),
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
      { source_id: "src_1", kind: "transient", message: "timeout" },
      AUTH,
    );
    expect(errRes.isError).toBe(false);
    expect(errClientQuery).toHaveBeenCalledWith(
      expect.stringContaining("sync_active_at = NULL"),
      ["bnd_1", "degraded", "timeout"],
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

  it("exposes structured JSON Schema for update_source_profile without lease_id and records INVALID_ARGUMENT audit message", async () => {
    // 1. Structured JSON Schema inspection
    const spec = MCP_TOOL_BY_NAME.get("update_source_profile");
    const props = (spec?.jsonSchema.properties as Record<string, Record<string, unknown>>) ?? {};
    expect(props).not.toHaveProperty("lease_id");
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
  });

  it("exposes delete_document and delete_documents only with documents:delete scope and sets destructiveHint annotation", () => {
    const { service } = makeDeps({} as unknown as PostgresService);
    const withoutDelete = service.listPermittedTools(AUTH);
    expect(withoutDelete.map((tool) => tool.name)).not.toContain("delete_document");
    expect(withoutDelete.map((tool) => tool.name)).not.toContain("delete_documents");

    const withDelete = service.listPermittedTools({
      ...AUTH,
      scopes: [...AUTH.scopes, "documents:delete"],
    });
    for (const toolName of ["delete_document", "delete_documents"]) {
      const tool = withDelete.find((item) => item.name === toolName);
      expect(tool).toBeDefined();
      expect(tool?.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      });
    }
  });

  it("deletes tenant-owned web_site document when expected_url matches, records tombstone by default, and writes audit", async () => {
    const deleteAuth: McpAuthContext = {
      ...AUTH,
      scopes: [...AUTH.scopes, "documents:delete"],
    };
    const executedSql: string[] = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        executedSql.push(sql);
        if (sql.includes("FROM documents d") && sql.includes("FOR UPDATE OF d")) {
          return {
            rowCount: 1,
            rows: [{
              id: "doc_wrong_url",
              source_id: "src_foodmate",
              title: "食品领域公示",
              canonical_url: "https://news.foodmate.net/2026-12-758887.html",
              owner_tenant_id: "tnt_alpha",
              platform: "web_site",
            }],
          };
        }
        return { rowCount: 1, rows: [] };
      }),
    };
    const db = {
      transaction: jest.fn(async (fn: (c: typeof client) => Promise<unknown>) => fn(client)),
    } as unknown as PostgresService;
    const { service, mcpAudit, authAudit } = makeDeps(db);

    // Tracking params on expected_url normalize cleanly to match canonical_url.
    const res = await service.callTool(
      "delete_document",
      {
        document_id: "doc_wrong_url",
        expected_url: "https://news.foodmate.net/2026-12-758887.html?utm_source=test#top",
        reason: "补录写错网址产生的重复记录",
      },
      deleteAuth,
    );
    expect(res.isError).toBe(false);
    expect(res.structuredContent).toEqual({
      deleted: true,
      document_id: "doc_wrong_url",
      source_id: "src_foodmate",
      title: "食品领域公示",
      canonical_url: "https://news.foodmate.net/2026-12-758887.html",
      tombstone_recorded: true,
      reason: "补录写错网址产生的重复记录",
    });
    expect(executedSql.some((s) => s.includes("DELETE FROM provider_receipts"))).toBe(true);
    expect(executedSql.some((s) => s.includes("DELETE FROM outbox_events"))).toBe(true);
    expect(executedSql.some((s) => s.includes("DELETE FROM documents"))).toBe(true);
    expect(executedSql.some((s) => s.includes("INSERT INTO tenant_document_tombstones"))).toBe(true);
    expect(authAudit.record).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "document.deleted",
      tenantId: "tnt_alpha",
      detail: expect.objectContaining({
        document_id: "doc_wrong_url",
        tombstone_recorded: true,
        reason: "补录写错网址产生的重复记录",
      }),
    }));
    expect(mcpAudit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({
      toolName: "delete_document",
      status: "success",
      detail: expect.objectContaining({
        document_id: "doc_wrong_url",
        tombstone_recorded: true,
      }),
    }));
  });

  it("supports record_tombstone=false without writing tenant_document_tombstones", async () => {
    const deleteAuth: McpAuthContext = {
      ...AUTH,
      scopes: [...AUTH.scopes, "documents:delete"],
    };
    const executedSql: string[] = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        executedSql.push(sql);
        if (sql.includes("FROM documents d") && sql.includes("FOR UPDATE OF d")) {
          return {
            rowCount: 1,
            rows: [{
              id: "doc_retry",
              source_id: "src_foodmate",
              title: "待重采文章",
              canonical_url: "https://news.foodmate.net/2026/12/758887.html",
              owner_tenant_id: "tnt_alpha",
              platform: "web_site",
            }],
          };
        }
        return { rowCount: 1, rows: [] };
      }),
    };
    const db = {
      transaction: jest.fn(async (fn: (c: typeof client) => Promise<unknown>) => fn(client)),
    } as unknown as PostgresService;
    const { service } = makeDeps(db);

    const res = await service.callTool(
      "delete_document",
      {
        document_id: "doc_retry",
        expected_url: "https://news.foodmate.net/2026/12/758887.html",
        reason: "删除残缺稿以便重新抓取",
        record_tombstone: false,
      },
      deleteAuth,
    );
    expect(res.isError).toBe(false);
    expect(res.structuredContent).toMatchObject({
      deleted: true,
      document_id: "doc_retry",
      tombstone_recorded: false,
    });
    expect(executedSql.some((s) => s.includes("DELETE FROM provider_receipts"))).toBe(true);
    expect(executedSql.some((s) => s.includes("DELETE FROM documents"))).toBe(true);
    expect(executedSql.some((s) => s.includes("INSERT INTO tenant_document_tombstones"))).toBe(false);
  });

  it("rejects delete_document on URL mismatch, shared document, missing document, or rate limit without deleting", async () => {
    const deleteAuth: McpAuthContext = {
      ...AUTH,
      scopes: [...AUTH.scopes, "documents:delete"],
    };
    const makeTxDb = (rows: Array<Record<string, unknown>>) => {
      const executedSql: string[] = [];
      const client = {
        query: jest.fn(async (sql: string) => {
          executedSql.push(sql);
          if (sql.includes("FOR UPDATE OF d")) {
            return { rowCount: rows.length, rows };
          }
          return { rowCount: 1, rows: [] };
        }),
      };
      const db = {
        transaction: jest.fn(async (fn: (c: typeof client) => Promise<unknown>) => fn(client)),
      } as unknown as PostgresService;
      return { db, executedSql };
    };

    // 1. expected_url mismatch -> DOCUMENT_URL_MISMATCH, zero deletes
    const mismatch = makeTxDb([{
      id: "doc_real",
      source_id: "src_1",
      title: "正确文章",
      canonical_url: "https://news.foodmate.net/2026/12/real.html",
      owner_tenant_id: "tnt_alpha",
      platform: "web_site",
    }]);
    const mismatchRes = await makeDeps(mismatch.db).service.callTool(
      "delete_document",
      {
        document_id: "doc_real",
        expected_url: "https://news.foodmate.net/2026/12/wrong.html",
        reason: "删错链",
      },
      deleteAuth,
    );
    expect(mismatchRes.isError).toBe(true);
    expect(JSON.parse(mismatchRes.content[0].text)).toMatchObject({
      error_code: "DOCUMENT_URL_MISMATCH",
      details: { document_id: "doc_real", actual_url: "https://news.foodmate.net/2026/12/real.html" },
    });
    expect(mismatch.executedSql.some((s) => s.includes("DELETE FROM"))).toBe(false);

    // 2. Shared document (owner_tenant_id = null) -> rejected, zero deletes
    const shared = makeTxDb([{
      id: "doc_shared",
      source_id: "src_1",
      title: "共享文章",
      canonical_url: "https://news.foodmate.net/2026/12/shared.html",
      owner_tenant_id: null,
      platform: "wechat",
    }]);
    const sharedRes = await makeDeps(shared.db).service.callTool(
      "delete_document",
      {
        document_id: "doc_shared",
        expected_url: "https://news.foodmate.net/2026/12/shared.html",
        reason: "尝试删共享",
      },
      deleteAuth,
    );
    expect(sharedRes.isError).toBe(true);
    expect(JSON.parse(sharedRes.content[0].text)).toMatchObject({ error_code: "INVALID_ARGUMENT" });
    expect(shared.executedSql.some((s) => s.includes("DELETE FROM"))).toBe(false);

    // 3. Missing / other-tenant document -> DOCUMENT_NOT_FOUND
    const missing = makeTxDb([]);
    const missingRes = await makeDeps(missing.db).service.callTool(
      "delete_document",
      {
        document_id: "doc_other_tenant",
        expected_url: "https://news.foodmate.net/2026/12/x.html",
        reason: "不存在",
      },
      deleteAuth,
    );
    expect(missingRes.isError).toBe(true);
    expect(JSON.parse(missingRes.content[0].text)).toMatchObject({ error_code: "DOCUMENT_NOT_FOUND" });

    // 4. Rate limit caps delete_document at 10/min per token
    const limiter = new McpRateLimiter();
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 10; i += 1) {
      expect(limiter.checkTool("stk_del", "delete_document", t0).allowed).toBe(true);
    }
    expect(limiter.checkTool("stk_del", "delete_document", t0).allowed).toBe(false);
  });

  it("paginates search_documents with numeric offset, next_offset, total, platform filter, and rejects out-of-range offset", async () => {
    const allDocs = [
      {
        document_id: "doc_3",
        source_id: "src_1",
        platform: "web_site",
        title: "益生菌临床进展",
        url: "https://news.foodmate.net/3.html",
        published_at: new Date("2026-12-09T10:00:00Z"),
        content_version: 1,
        summary: "益生菌摘要",
      },
      {
        document_id: "doc_2",
        source_id: "src_mp_1",
        platform: "wechat_mp",
        title: "白酒行业报告",
        url: "https://mp.weixin.qq.com/s/demo2",
        published_at: new Date("2026-12-08T10:00:00Z"),
        content_version: 1,
        summary: "白酒摘要",
      },
      {
        document_id: "doc_1",
        source_id: "src_1",
        platform: "web_site",
        title: "包装机械展",
        url: "https://news.foodmate.net/1.html",
        published_at: new Date("2026-12-07T10:00:00Z"),
        content_version: 1,
        summary: "包装摘要",
      },
    ];
    const db = {
      query: jest.fn(async (sql: string, values: unknown[]) => {
        const platformFilter = sql.includes("d.platform = $") ? String(values[1]) : null;
        const filtered = platformFilter
          ? allDocs.filter((doc) => doc.platform === platformFilter)
          : allDocs;
        if (sql.includes("COUNT(*)::int AS total")) {
          return { rowCount: 1, rows: [{ total: filtered.length }] };
        }
        expect(sql).toContain("ORDER BY d.published_at DESC NULLS LAST, d.first_seen_at DESC, d.id DESC");
        const limitPlusOne = Number(values[values.length - 2]);
        const offset = Number(values[values.length - 1]);
        const slice = filtered.slice(offset, offset + limitPlusOne);
        return { rowCount: slice.length, rows: slice };
      }),
    } as unknown as PostgresService;
    const { service } = makeDeps(db);

    // Page 1 without platform returns both web_site and wechat_mp with platform metadata.
    const page1 = await service.callTool("search_documents", { limit: 2 }, AUTH);
    expect(page1.isError).toBe(false);
    const body1 = page1.structuredContent as {
      documents: Array<{ document_id: string; platform: string }>;
      total: number;
      offset: number;
      next_offset: number | null;
    };
    expect(body1.total).toBe(3);
    expect(body1.offset).toBe(0);
    expect(body1.documents.map((d) => [d.document_id, d.platform])).toEqual([
      ["doc_3", "web_site"],
      ["doc_2", "wechat_mp"],
    ]);
    expect(body1.next_offset).toBe(2);

    // Page 2 using numeric next_offset returns remaining 1 doc + next_offset=null.
    const page2 = await service.callTool(
      "search_documents",
      { limit: 2, offset: body1.next_offset },
      AUTH,
    );
    expect(page2.isError).toBe(false);
    const body2 = page2.structuredContent as {
      documents: Array<{ document_id: string }>;
      total: number;
      offset: number;
      next_offset: number | null;
    };
    expect(body2.total).toBe(3);
    expect(body2.offset).toBe(2);
    expect(body2.documents.map((d) => d.document_id)).toEqual(["doc_1"]);
    expect(body2.next_offset).toBeNull();

    // Filtering by platform=web_site excludes shared wechat_mp documents.
    const webOnly = await service.callTool(
      "search_documents",
      { platform: "web_site", limit: 10 },
      AUTH,
    );
    expect(webOnly.isError).toBe(false);
    const webBody = webOnly.structuredContent as {
      documents: Array<{ document_id: string; platform: string }>;
      total: number;
      next_offset: number | null;
    };
    expect(webBody.total).toBe(2);
    expect(webBody.next_offset).toBeNull();
    expect(webBody.documents.map((d) => [d.document_id, d.platform])).toEqual([
      ["doc_3", "web_site"],
      ["doc_1", "web_site"],
    ]);

    // Filtering by platform=wechat_mp returns only wechat_mp documents.
    const mpOnly = await service.callTool(
      "search_documents",
      { platform: "wechat_mp", limit: 10 },
      AUTH,
    );
    expect(mpOnly.isError).toBe(false);
    const mpBody = mpOnly.structuredContent as {
      documents: Array<{ document_id: string; platform: string }>;
      total: number;
    };
    expect(mpBody.total).toBe(1);
    expect(mpBody.documents.map((d) => [d.document_id, d.platform])).toEqual([
      ["doc_2", "wechat_mp"],
    ]);

    // Out-of-range offset >= total fails explicitly with INVALID_ARGUMENT.
    const outOfRange = await service.callTool(
      "search_documents",
      { limit: 50, offset: 761 },
      AUTH,
    );
    expect(outOfRange.isError).toBe(true);
    expect(JSON.parse(outOfRange.content[0].text)).toMatchObject({
      error_code: "INVALID_ARGUMENT",
      details: { offset: 761, total: 3 },
    });
  });

  it("batch-deletes documents with per-item partial isolation, deduplication, audit, and rate limit", async () => {
    const deleteAuth: McpAuthContext = {
      ...AUTH,
      scopes: [...AUTH.scopes, "documents:delete"],
    };
    const docsById = new Map<string, Record<string, unknown>>([
      [
        "doc_a",
        {
          id: "doc_a",
          source_id: "src_1",
          title: "白酒报告",
          canonical_url: "https://news.foodmate.net/a.html",
          owner_tenant_id: "tnt_alpha",
          platform: "web_site",
        },
      ],
      [
        "doc_b",
        {
          id: "doc_b",
          source_id: "src_1",
          title: "包装机械",
          canonical_url: "https://news.foodmate.net/b.html",
          owner_tenant_id: "tnt_alpha",
          platform: "web_site",
        },
      ],
    ]);
    const deletedIds: string[] = [];
    const tombstonedUrls: string[] = [];
    const db = {
      transaction: jest.fn(async (fn: (c: { query: jest.Mock }) => Promise<unknown>) => {
        const client = {
          query: jest.fn(async (sql: string, params: unknown[]) => {
            if (sql.includes("FOR UPDATE OF d")) {
              const doc = docsById.get(String(params[1]));
              return doc ? { rowCount: 1, rows: [doc] } : { rowCount: 0, rows: [] };
            }
            if (sql.includes("DELETE FROM documents")) {
              deletedIds.push(String(params[0]));
              docsById.delete(String(params[0]));
            }
            if (sql.includes("INSERT INTO tenant_document_tombstones")) {
              tombstonedUrls.push(String(params[1]));
            }
            return { rowCount: 1, rows: [] };
          }),
        };
        return fn(client);
      }),
    } as unknown as PostgresService;
    const { service, mcpAudit, authAudit } = makeDeps(db);

    const res = await service.callTool(
      "delete_documents",
      {
        reason: "清理非益生菌行业存量文章",
        items: [
          { document_id: "doc_a", expected_url: "https://news.foodmate.net/a.html" },
          { document_id: "doc_a", expected_url: "https://news.foodmate.net/a.html" }, // duplicate in batch
          { document_id: "doc_b", expected_url: "https://news.foodmate.net/WRONG.html" }, // URL mismatch
          { document_id: "doc_gone", expected_url: "https://news.foodmate.net/gone.html" }, // missing
        ],
      },
      deleteAuth,
    );
    expect(res.isError).toBe(false);
    expect(res.structuredContent).toEqual({
      results: [
        {
          document_id: "doc_a",
          status: "deleted",
          source_id: "src_1",
          title: "白酒报告",
          canonical_url: "https://news.foodmate.net/a.html",
          tombstone_recorded: true,
        },
        {
          document_id: "doc_a",
          status: "failed",
          error_code: "INVALID_ARGUMENT",
          message: "同一批次中存在重复的 document_id，已跳过",
        },
        {
          document_id: "doc_b",
          status: "failed",
          error_code: "DOCUMENT_URL_MISMATCH",
          message: "expected_url 与目标文章实际 URL 不一致，已拒绝删除以防误删",
        },
        {
          document_id: "doc_gone",
          status: "failed",
          error_code: "DOCUMENT_NOT_FOUND",
          message: "文章不存在或无权访问",
        },
      ],
      stats: { total: 4, deleted: 1, failed: 3, tombstoned: 1 },
      reason: "清理非益生菌行业存量文章",
    });
    expect(deletedIds).toEqual(["doc_a"]);
    expect(tombstonedUrls).toEqual(["https://news.foodmate.net/a.html"]);
    // doc_b remains untouched because expected_url did not match.
    expect(docsById.has("doc_b")).toBe(true);
    expect(authAudit.record).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "documents.batch_deleted",
      tenantId: "tnt_alpha",
      detail: expect.objectContaining({
        stats: { total: 4, deleted: 1, failed: 3, tombstoned: 1 },
        document_ids: ["doc_a"],
      }),
    }));
    expect(mcpAudit.recordAsync).toHaveBeenCalledWith(expect.objectContaining({
      toolName: "delete_documents",
      status: "success",
      detail: expect.objectContaining({
        stats: { total: 4, deleted: 1, failed: 3, tombstoned: 1 },
      }),
    }));

    // Exceeding 50 items per batch fails schema validation.
    const tooMany = await service.callTool(
      "delete_documents",
      {
        reason: "too many",
        items: Array.from({ length: 51 }, (_, idx) => ({
          document_id: `doc_${idx}`,
          expected_url: `https://news.foodmate.net/${idx}.html`,
        })),
      },
      deleteAuth,
    );
    expect(tooMany.isError).toBe(true);
    expect(JSON.parse(tooMany.content[0].text)).toMatchObject({ error_code: "INVALID_ARGUMENT" });

    // Rate limit caps delete_documents at 5/min per token.
    const limiter = new McpRateLimiter();
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 5; i += 1) {
      expect(limiter.checkTool("stk_batch", "delete_documents", t0).allowed).toBe(true);
    }
    expect(limiter.checkTool("stk_batch", "delete_documents", t0).allowed).toBe(false);
  });
});
