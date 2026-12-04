import { Injectable, Logger } from "@nestjs/common";
import { PoolClient } from "pg";
import { AuthAuditService } from "../auth/auth.audit.service";
import { createId } from "../common/id";
import {
  isHostAllowedByWhitelist,
  validatePublicWebUrl,
  validateSameRegistrableHost,
  validateSameRegistrableUrl,
} from "../common/web-domain";
import { PostgresService } from "../data/postgres.service";
import { ArticleSummaryCandidate, ArticleSummaryService } from "../documents/article-summary.service";
import { DocumentIngestWriter } from "../documents/document-ingest-writer";
import { canonicalizeUrl } from "../documents/url-normalizer";
import { McpAuthContext } from "../service-tokens/service-tokens.types";
import { McpAuditService } from "./mcp-audit.service";
import {
  formatMcpToolError,
  formatMcpToolSuccess,
  McpToolCallResult,
  McpToolError,
} from "./mcp.errors";
import { McpRateLimiter } from "./mcp.rate-limit";
import {
  checkKnownUrlsInputSchema,
  claimDueSourcesInputSchema,
  completeSourceSyncInputSchema,
  getDocumentInputSchema,
  getSourceInputSchema,
  ingestArticlesInputSchema,
  listSourcesInputSchema,
  MCP_TOOL_BY_NAME,
  MCP_TOOLS,
  renewLeaseInputSchema,
  reportSourceErrorInputSchema,
  searchDocumentsInputSchema,
  updateSourceProfileInputSchema,
} from "./mcp-tools";

const MAX_ARTICLES_PER_BATCH = 20;
const MAX_SINGLE_ARTICLE_BYTES = 2 * 1024 * 1024;
const MAX_BATCH_BYTES = 8 * 1024 * 1024;
const MAX_PROFILE_BYTES = 64 * 1024;
const MAX_LEASE_TOTAL_MS = 3600 * 1000;
const MAX_DOCUMENT_CONTENT_BYTES = 200 * 1024;
const ALLOWED_ARTICLE_METADATA_KEYS = new Set([
  "channel",
  "fetched_at",
  "parser",
  "summary",
  "original_author",
]);
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const VALID_STRATEGIES = new Set(["rss", "list", "daily_archive", "browser"]);

export type McpReportErrorKind =
  | "transient"
  | "rate_limited"
  | "auth_required"
  | "parse_failed"
  | "blocked";

export function computeMcpErrorBackoff(
  kind: McpReportErrorKind,
  consecutiveFailures: number,
  retryAfterSec?: number | null,
): { backoffSec: number; bindingStatus: "rate_limited" | "auth_required" | "degraded" } {
  const failures = Number.isFinite(consecutiveFailures) ? Math.max(1, Math.trunc(consecutiveFailures)) : 1;
  if (kind === "rate_limited") {
    const raw = typeof retryAfterSec === "number" && Number.isFinite(retryAfterSec)
      ? Math.trunc(retryAfterSec)
      : 3600;
    return {
      backoffSec: Math.min(7200, Math.max(300, raw)),
      bindingStatus: "rate_limited",
    };
  }
  if (kind === "auth_required") {
    return { backoffSec: 21_600, bindingStatus: "auth_required" };
  }
  if (kind === "blocked") {
    return { backoffSec: 21_600, bindingStatus: "degraded" };
  }
  if (kind === "parse_failed") {
    return { backoffSec: failures >= 3 ? 21_600 : 1800, bindingStatus: "degraded" };
  }
  // transient: 15 min exponential backoff capped at 6h
  const backoffSec = Math.min(21_600, 900 * (2 ** Math.max(0, failures - 1)));
  return { backoffSec, bindingStatus: "degraded" };
}

export function computeMcpCompleteNextPoll(
  pollIntervalSec: number,
  status: "success" | "no_updates" | "partial",
  suggestedNextPollAt?: string | null,
  nowMs = Date.now(),
  randomFn = Math.random,
): Date {
  const minMs = nowMs + 60_000;
  const maxMs = nowMs + 86_400_000;
  if (suggestedNextPollAt) {
    const parsed = Date.parse(suggestedNextPollAt);
    if (!Number.isNaN(parsed)) {
      return new Date(Math.min(maxMs, Math.max(minMs, parsed)));
    }
  }
  const safeInterval = Number.isFinite(pollIntervalSec) && pollIntervalSec > 0
    ? Math.trunc(pollIntervalSec)
    : 1800;
  if (status === "partial") {
    return new Date(nowMs + Math.max(safeInterval, 600) * 1000);
  }
  const maxJitter = Math.min(300, Math.floor(safeInterval * 0.1));
  const jitter = Math.floor(randomFn() * (maxJitter + 1));
  return new Date(nowMs + (safeInterval + jitter) * 1000);
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseIsoDateStrict(value: string): Date | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date;
}

function decodeOffsetCursor(cursor: string | null | undefined): number {
  if (!cursor) return 0;
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = Number(decoded);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function encodeOffsetCursor(offset: number): string {
  return Buffer.from(String(offset), "utf8").toString("base64url");
}

function computeSyncState(row: {
  binding_status: string | null;
  last_success_at: Date | string | null;
  next_poll_at: Date | string | null;
}, nowMs: number): "error" | "never_synced" | "due" | "synced" {
  if (
    row.binding_status === "degraded"
    || row.binding_status === "rate_limited"
    || row.binding_status === "auth_required"
  ) {
    return "error";
  }
  if (!row.last_success_at) return "never_synced";
  const nextPollMs = row.next_poll_at
    ? (row.next_poll_at instanceof Date ? row.next_poll_at.getTime() : Date.parse(String(row.next_poll_at)))
    : 0;
  if (Number.isFinite(nextPollMs) && nextPollMs <= nowMs) return "due";
  return "synced";
}

function leaseView(leaseUntil: Date | string | null | undefined, nowMs = Date.now()) {
  const iso = toIso(leaseUntil);
  if (!iso) return { active: false, expires_at: null };
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms <= nowMs) return { active: false, expires_at: null };
  return { active: true, expires_at: iso };
}

interface SourceBindingContextRow {
  source_id: string;
  source_name: string;
  platform: string;
  source_enabled: boolean;
  tenant_enabled: boolean;
  poll_interval_sec: number;
  sync_lease_owner: string | null;
  sync_lease_started_at: Date | string | null;
  sync_lease_until: Date | string | null;
  sync_lease_created?: number | null;
  binding_id: string;
  provider: string;
  provider_source_id: string;
  binding_status: string;
  provider_config: Record<string, unknown> | null;
}

@Injectable()
export class McpService {
  private readonly logger = new Logger(McpService.name);

  constructor(
    private readonly db: PostgresService,
    private readonly ingestWriter: DocumentIngestWriter,
    private readonly articleSummaries: ArticleSummaryService,
    private readonly mcpAudit: McpAuditService,
    private readonly authAudit: AuthAuditService,
    private readonly rateLimiter: McpRateLimiter,
  ) {}

  listPermittedTools(auth: McpAuthContext) {
    const scopeSet = new Set<string>(auth.scopes);
    return MCP_TOOLS
      .filter((tool) => scopeSet.has(tool.requiredScope))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.jsonSchema,
      }));
  }

  async callTool(
    toolName: string,
    rawArgs: unknown,
    auth: McpAuthContext,
    options: { skipRateLimitCheck?: boolean } = {},
  ): Promise<McpToolCallResult> {
    const startedAt = Date.now();
    const spec = MCP_TOOL_BY_NAME.get(toolName);
    const sourceId = isObject(rawArgs) && typeof rawArgs.source_id === "string"
      ? rawArgs.source_id
      : null;

    if (!spec) {
      const err = new McpToolError("INVALID_ARGUMENT", `未知工具：${toolName}`, false);
      this.mcpAudit.recordAsync({
        tokenId: auth.tokenId,
        tenantId: auth.tenantId,
        toolName,
        sourceId,
        status: "error",
        errorCode: err.errorCode,
        durationMs: Date.now() - startedAt,
        requestId: auth.requestId,
        detail: { message: err.message.slice(0, 300) },
      });
      return formatMcpToolError(err);
    }

    if (!auth.scopes.includes(spec.requiredScope)) {
      const err = new McpToolError("AUTH_SCOPE_DENIED", `当前服务令牌缺少所需权限：${spec.requiredScope}`, false);
      this.mcpAudit.recordAsync({
        tokenId: auth.tokenId,
        tenantId: auth.tenantId,
        toolName,
        sourceId,
        status: "denied",
        errorCode: err.errorCode,
        durationMs: Date.now() - startedAt,
        requestId: auth.requestId,
      });
      return formatMcpToolError(err);
    }

    if (!options.skipRateLimitCheck) {
      const rateCheck = this.rateLimiter.checkTool(auth.tokenId, toolName);
      if (!rateCheck.allowed) {
        const err = new McpToolError(
          "RATE_LIMITED",
          `工具 ${toolName} 触发速率限制，请 ${rateCheck.retryAfterSec} 秒后重试`,
          true,
          { retry_after_sec: rateCheck.retryAfterSec },
        );
        this.mcpAudit.recordAsync({
          tokenId: auth.tokenId,
          tenantId: auth.tenantId,
          toolName,
          sourceId,
          status: "rate_limited",
          errorCode: err.errorCode,
          durationMs: Date.now() - startedAt,
          requestId: auth.requestId,
        });
        return formatMcpToolError(err);
      }
    }

    const parsed = spec.inputSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
      const err = new McpToolError(
        "INVALID_ARGUMENT",
        `参数校验失败：${path}${issue?.message ?? "格式不正确"}`,
        false,
      );
      this.mcpAudit.recordAsync({
        tokenId: auth.tokenId,
        tenantId: auth.tenantId,
        toolName,
        sourceId,
        status: "error",
        errorCode: err.errorCode,
        durationMs: Date.now() - startedAt,
        requestId: auth.requestId,
        detail: { message: err.message.slice(0, 300) },
      });
      return formatMcpToolError(err);
    }

    try {
      const data = await this.dispatchTool(toolName, parsed.data, auth);
      this.mcpAudit.recordAsync({
        tokenId: auth.tokenId,
        tenantId: auth.tenantId,
        toolName,
        sourceId,
        status: "success",
        errorCode: null,
        durationMs: Date.now() - startedAt,
        requestId: auth.requestId,
        detail: this.summarizeSuccessAudit(toolName, data),
      });
      return formatMcpToolSuccess(data);
    } catch (error) {
      const toolError = error instanceof McpToolError
        ? error
        : new McpToolError(
            "INTERNAL",
            error instanceof Error ? error.message.slice(0, 500) : "服务端内部异常",
            true,
          );
      if (toolError.errorCode === "INTERNAL") {
        this.logger.error(`MCP tool ${toolName} failed: ${error instanceof Error ? error.stack : String(error)}`);
      }
      this.mcpAudit.recordAsync({
        tokenId: auth.tokenId,
        tenantId: auth.tenantId,
        toolName,
        sourceId,
        status: "error",
        errorCode: toolError.errorCode,
        durationMs: Date.now() - startedAt,
        requestId: auth.requestId,
        detail: { message: toolError.message.slice(0, 300) },
      });
      return formatMcpToolError(toolError);
    }
  }

  private summarizeSuccessAudit(toolName: string, data: Record<string, unknown>): Record<string, unknown> {
    if (toolName === "claim_due_sources" && Array.isArray(data.leases)) {
      const sourceIds = data.leases
        .map((item) => (isObject(item) && typeof item.source_id === "string" ? item.source_id : null))
        .filter((id): id is string => Boolean(id));
      return {
        claimed: data.leases.length,
        ...(sourceIds.length > 0 ? { source_ids: sourceIds } : {}),
      };
    }
    if (toolName === "check_known_urls" && isObject(data.stats)) {
      return { stats: data.stats };
    }
    if (toolName === "ingest_articles" && isObject(data.stats)) {
      return { stats: data.stats };
    }
    if (toolName === "update_source_profile") {
      return { profile_version: data.profile_version, updated_fields: data.updated_fields };
    }
    return {};
  }

  private async dispatchTool(
    toolName: string,
    input: unknown,
    auth: McpAuthContext,
  ): Promise<Record<string, unknown>> {
    switch (toolName) {
      case "list_sources":
        return this.listSources(auth, input as ReturnType<typeof listSourcesInputSchema.parse>);
      case "get_source":
        return this.getSource(auth, input as ReturnType<typeof getSourceInputSchema.parse>);
      case "claim_due_sources":
        return this.claimDueSources(auth, input as ReturnType<typeof claimDueSourcesInputSchema.parse>);
      case "renew_lease":
        return this.renewLease(auth, input as ReturnType<typeof renewLeaseInputSchema.parse>);
      case "check_known_urls":
        return this.checkKnownUrls(auth, input as ReturnType<typeof checkKnownUrlsInputSchema.parse>);
      case "ingest_articles":
        return this.ingestArticles(auth, input as ReturnType<typeof ingestArticlesInputSchema.parse>);
      case "complete_source_sync":
        return this.completeSourceSync(auth, input as ReturnType<typeof completeSourceSyncInputSchema.parse>);
      case "report_source_error":
        return this.reportSourceError(auth, input as ReturnType<typeof reportSourceErrorInputSchema.parse>);
      case "update_source_profile":
        return this.updateSourceProfile(auth, input as ReturnType<typeof updateSourceProfileInputSchema.parse>);
      case "search_documents":
        return this.searchDocuments(auth, input as ReturnType<typeof searchDocumentsInputSchema.parse>);
      case "get_document":
        return this.getDocument(auth, input as ReturnType<typeof getDocumentInputSchema.parse>);
      default:
        throw new McpToolError("INVALID_ARGUMENT", `未知工具：${toolName}`, false);
    }
  }

  async listSources(
    auth: McpAuthContext,
    input: ReturnType<typeof listSourcesInputSchema.parse>,
  ) {
    const limit = input.limit ?? 50;
    const offset = decodeOffsetCursor(input.cursor);
    const values: unknown[] = [auth.tenantId];
    const where: string[] = [
      "ts.tenant_id = $1",
      "b.provider = 'mcp'",
    ];
    if (typeof input.enabled === "boolean") {
      values.push(input.enabled);
      where.push(`(ts.enabled = $${values.length} AND s.enabled = $${values.length})`);
    }
    if (input.group_id) {
      values.push(input.group_id);
      where.push(`ts.group_id = $${values.length}`);
    }
    values.push(limit + 1);
    const limitParam = `$${values.length}`;
    values.push(offset);
    const offsetParam = `$${values.length}`;

    const result = await this.db.query<{
      source_id: string;
      name: string;
      platform: string;
      group_id: string | null;
      enabled: boolean;
      poll_interval_sec: number;
      next_poll_at: Date | string | null;
      last_document_at: Date | string | null;
      sync_lease_until: Date | string | null;
      binding_status: string;
      last_success_at: Date | string | null;
      provider: string;
      provider_source_id: string;
      provider_config: Record<string, unknown> | null;
    }>(
      `SELECT s.id AS source_id,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS name,
              s.platform,
              ts.group_id,
              (ts.enabled AND s.enabled) AS enabled,
              s.poll_interval_sec,
              s.next_poll_at,
              s.last_document_at,
              s.sync_lease_until,
              b.status AS binding_status,
              b.last_success_at,
              b.provider,
              b.provider_source_id,
              b.provider_config
       FROM tenant_sources ts
       JOIN sources s ON s.id = ts.source_id
       JOIN source_provider_bindings b ON b.source_id = s.id AND b.enabled
       WHERE ${where.join(" AND ")}
       ORDER BY ts.priority ASC, s.priority ASC, s.created_at ASC
       LIMIT ${limitParam} OFFSET ${offsetParam}`,
      values,
    );

    const hasMore = result.rows.length > limit;
    const rows = hasMore ? result.rows.slice(0, limit) : result.rows;
    const nowMs = Date.now();

    const sources = rows.map((row) => {
      const cfg = isObject(row.provider_config) ? row.provider_config : {};
      const channelsRaw = Array.isArray(cfg.channels) ? cfg.channels : [];
      const channels = channelsRaw
        .filter(isObject)
        .map((ch) => ({
          key: typeof ch.key === "string" ? ch.key : "",
          name: typeof ch.name === "string" ? ch.name : "",
        }))
        .filter((ch) => ch.key || ch.name);

      return {
        source_id: row.source_id,
        name: row.name,
        site_url: typeof cfg.site_url === "string" ? cfg.site_url : null,
        platform: row.platform,
        group_id: row.group_id,
        enabled: row.enabled,
        poll_interval_sec: row.poll_interval_sec,
        next_poll_at: toIso(row.next_poll_at),
        last_document_at: toIso(row.last_document_at),
        binding_status: row.binding_status,
        sync_state: computeSyncState(row, nowMs),
        last_success_at: toIso(row.last_success_at),
        provider: row.provider,
        provider_source_id: row.provider_source_id,
        profile_status: typeof cfg.profile_status === "string" ? cfg.profile_status : "pending",
        profile_version: typeof cfg.profile_version === "number" ? cfg.profile_version : 1,
        skill: typeof cfg.skill === "string" ? cfg.skill : null,
        skill_version: typeof cfg.skill_version === "string" ? cfg.skill_version : null,
        skill_origin: typeof cfg.skill_origin === "string" ? cfg.skill_origin : null,
        channels,
        lease: leaseView(row.sync_lease_until, nowMs),
      };
    });

    return {
      sources,
      next_cursor: hasMore ? encodeOffsetCursor(offset + limit) : null,
    };
  }

  async getSource(
    auth: McpAuthContext,
    input: ReturnType<typeof getSourceInputSchema.parse>,
  ) {
    const existsRes = await this.db.query<{ id: string }>(
      "SELECT id FROM sources WHERE id = $1",
      [input.source_id],
    );
    if (!existsRes.rowCount) {
      throw new McpToolError("SOURCE_NOT_FOUND", "来源不存在", false, { source_id: input.source_id });
    }

    const result = await this.db.query<{
      source_id: string;
      name: string;
      platform: string;
      enabled: boolean;
      poll_interval_sec: number;
      next_poll_at: Date | string | null;
      sync_lease_until: Date | string | null;
      provider: string;
      provider_source_id: string;
      binding_status: string;
      last_success_at: Date | string | null;
      last_error: string | null;
      last_error_at: Date | string | null;
      provider_config: Record<string, unknown> | null;
      last_seen_published_at: Date | string | null;
      last_successful_poll_at: Date | string | null;
      consecutive_failures: number | null;
      document_count: number;
      last_7d_document_count: number;
    }>(
      `SELECT s.id AS source_id,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS name,
              s.platform,
              (ts.enabled AND s.enabled) AS enabled,
              s.poll_interval_sec,
              s.next_poll_at,
              s.sync_lease_until,
              b.provider,
              b.provider_source_id,
              b.status AS binding_status,
              b.last_success_at,
              b.last_error,
              b.last_error_at,
              b.provider_config,
              c.last_seen_published_at,
              c.last_successful_poll_at,
              COALESCE(c.consecutive_failures, 0) AS consecutive_failures,
              (SELECT count(*)::int FROM documents d
               WHERE d.source_id = s.id AND d.owner_tenant_id = $1) AS document_count,
              (SELECT count(*)::int FROM documents d
               WHERE d.source_id = s.id AND d.owner_tenant_id = $1
                 AND d.first_seen_at >= now() - interval '7 days') AS last_7d_document_count
       FROM tenant_sources ts
       JOIN sources s ON s.id = ts.source_id
       JOIN source_provider_bindings b ON b.source_id = s.id AND b.enabled AND b.provider = 'mcp'
       LEFT JOIN ingestion_cursors c ON c.binding_id = b.id
       WHERE ts.tenant_id = $1 AND s.id = $2
       LIMIT 1`,
      [auth.tenantId, input.source_id],
    );
    if (!result.rowCount) {
      throw new McpToolError("SOURCE_NOT_LINKED", "当前工作空间未订阅该来源", false, { source_id: input.source_id });
    }
    const row = result.rows[0];
    const cfg = isObject(row.provider_config) ? row.provider_config : {};

    return {
      source: {
        source_id: row.source_id,
        name: row.name,
        site_url: typeof cfg.site_url === "string" ? cfg.site_url : null,
        platform: row.platform,
        enabled: row.enabled,
        poll_interval_sec: row.poll_interval_sec,
        next_poll_at: toIso(row.next_poll_at),
        binding: {
          provider: row.provider,
          provider_source_id: row.provider_source_id,
          status: row.binding_status,
          last_success_at: toIso(row.last_success_at),
          last_error: row.last_error,
          last_error_at: toIso(row.last_error_at),
        },
        provider_config: cfg,
        cursor: {
          last_seen_published_at: toIso(row.last_seen_published_at),
          last_successful_poll_at: toIso(row.last_successful_poll_at),
          consecutive_failures: Number(row.consecutive_failures ?? 0),
        },
        stats: {
          document_count: Number(row.document_count ?? 0),
          last_7d_document_count: Number(row.last_7d_document_count ?? 0),
        },
        lease: leaseView(row.sync_lease_until),
      },
    };
  }

  async claimDueSources(
    auth: McpAuthContext,
    input: ReturnType<typeof claimDueSourcesInputSchema.parse>,
  ) {
    const limit = input.limit ?? 5;
    const leaseSeconds = input.lease_seconds ?? 900;
    const preGeneratedLeases = Array.from({ length: limit }, () => createId("lease"));

    const claimed = await this.db.transaction(async (client) => {
      const result = await client.query<{
        lease_id: string;
        source_id: string;
        name: string;
        platform: string;
        lease_expires_at: Date | string;
        last_success_at: Date | string | null;
        provider_config: Record<string, unknown> | null;
        last_seen_published_at: Date | string | null;
        last_successful_poll_at: Date | string | null;
        consecutive_failures: number | null;
      }>(
        `WITH locked AS (
           SELECT s.id, ts.priority AS ts_priority, s.priority AS s_priority, s.next_poll_at
           FROM sources s
           JOIN tenant_sources ts
             ON ts.source_id = s.id AND ts.tenant_id = $1 AND ts.enabled
           JOIN source_provider_bindings b
             ON b.source_id = s.id AND b.enabled AND b.provider = 'mcp'
           WHERE s.enabled
             AND s.next_poll_at <= now()
             AND (s.sync_lease_until IS NULL OR s.sync_lease_until < now())
           ORDER BY ts.priority, s.priority, s.next_poll_at
           LIMIT $2
           FOR UPDATE OF s SKIP LOCKED
         ),
         due AS (
           SELECT id, row_number() OVER (ORDER BY ts_priority, s_priority, next_poll_at) AS rn
           FROM locked
         ),
         updated AS (
           UPDATE sources s
           SET sync_lease_owner = ($3::text[])[due.rn],
               sync_lease_started_at = now(),
               sync_lease_until = now() + ($4 * interval '1 second'),
               sync_lease_created = 0,
               updated_at = now()
           FROM due
           WHERE s.id = due.id
           RETURNING s.id, s.name, s.platform, s.sync_lease_owner AS lease_id, s.sync_lease_until AS lease_expires_at
         )
         SELECT u.lease_id,
                u.id AS source_id,
                COALESCE(NULLIF(ts.alias_name, ''), u.name) AS name,
                u.platform,
                u.lease_expires_at,
                b.last_success_at,
                b.provider_config,
                c.last_seen_published_at,
                c.last_successful_poll_at,
                COALESCE(c.consecutive_failures, 0) AS consecutive_failures
         FROM updated u
         JOIN tenant_sources ts ON ts.source_id = u.id AND ts.tenant_id = $1
         JOIN source_provider_bindings b ON b.source_id = u.id AND b.enabled AND b.provider = 'mcp'
         LEFT JOIN ingestion_cursors c ON c.binding_id = b.id`,
        [auth.tenantId, limit, preGeneratedLeases, leaseSeconds],
      );
      return result.rows;
    });

    const leases = claimed.map((row) => {
      const cfg = isObject(row.provider_config) ? row.provider_config : {};
      return {
        lease_id: row.lease_id,
        source_id: row.source_id,
        name: row.name,
        site_url: typeof cfg.site_url === "string" ? cfg.site_url : null,
        platform: row.platform,
        first_sync: !row.last_success_at,
        profile_status: typeof cfg.profile_status === "string" ? cfg.profile_status : "pending",
        profile_version: typeof cfg.profile_version === "number" ? cfg.profile_version : 1,
        skill: typeof cfg.skill === "string" ? cfg.skill : null,
        skill_version: typeof cfg.skill_version === "string" ? cfg.skill_version : null,
        skill_origin: typeof cfg.skill_origin === "string" ? cfg.skill_origin : null,
        provider_config: cfg,
        cursor: {
          last_seen_published_at: toIso(row.last_seen_published_at),
          last_successful_poll_at: toIso(row.last_successful_poll_at),
          consecutive_failures: Number(row.consecutive_failures ?? 0),
        },
        lease_expires_at: toIso(row.lease_expires_at),
      };
    });

    return {
      leases,
      server_time: new Date().toISOString(),
    };
  }

  async renewLease(
    auth: McpAuthContext,
    input: ReturnType<typeof renewLeaseInputSchema.parse>,
  ) {
    const extendSeconds = input.extend_seconds ?? 900;
    return this.db.transaction(async (client) => {
      const ctx = await this.lockTenantSourceForLease(client, auth.tenantId, input.source_id);
      this.assertActiveLease(ctx, input.lease_id);

      const nowMs = Date.now();
      const startedMs = ctx.sync_lease_started_at
        ? (ctx.sync_lease_started_at instanceof Date
            ? ctx.sync_lease_started_at.getTime()
            : Date.parse(String(ctx.sync_lease_started_at)))
        : nowMs;
      const proposedUntilMs = nowMs + extendSeconds * 1000;
      if (Number.isFinite(startedMs) && proposedUntilMs - startedMs > MAX_LEASE_TOTAL_MS) {
        throw new McpToolError(
          "LEASE_TOTAL_EXCEEDED",
          "单次同步租约总时长已超过 60 分钟上限，请尽快收尾",
          false,
          { source_id: input.source_id, max_total_seconds: 3600 },
        );
      }

      const newUntil = new Date(proposedUntilMs);
      await client.query(
        `UPDATE sources SET sync_lease_until = $2, updated_at = now() WHERE id = $1`,
        [input.source_id, newUntil],
      );
      return {
        lease_id: input.lease_id,
        lease_expires_at: newUntil.toISOString(),
      };
    });
  }

  async checkKnownUrls(
    auth: McpAuthContext,
    input: ReturnType<typeof checkKnownUrlsInputSchema.parse>,
  ) {
    const existsRes = await this.db.query<{ id: string }>(
      "SELECT id FROM sources WHERE id = $1",
      [input.source_id],
    );
    if (!existsRes.rowCount) {
      throw new McpToolError("SOURCE_NOT_FOUND", "来源不存在", false, { source_id: input.source_id });
    }
    const linkRes = await this.db.query<{ binding_id: string }>(
      `SELECT b.id AS binding_id
       FROM tenant_sources ts
       JOIN source_provider_bindings b ON b.source_id = ts.source_id AND b.enabled AND b.provider = 'mcp'
       WHERE ts.tenant_id = $1 AND ts.source_id = $2
       LIMIT 1`,
      [auth.tenantId, input.source_id],
    );
    if (!linkRes.rowCount) {
      throw new McpToolError("SOURCE_NOT_LINKED", "当前工作空间未订阅该来源", false, { source_id: input.source_id });
    }
    const bindingId = linkRes.rows[0].binding_id;

    // Deduplicate input URLs by canonical form while preserving order
    const canonicalToRaw = new Map<string, string>();
    for (const rawUrl of input.urls) {
      const canonical = canonicalizeUrl(rawUrl);
      if (canonical && !canonicalToRaw.has(canonical)) {
        canonicalToRaw.set(canonical, rawUrl.trim());
      }
    }
    const canonicalList = Array.from(canonicalToRaw.keys());

    const [docsRes, tombstonesRes, receiptsRes] = await Promise.all([
      this.db.query<{ canonical_url: string }>(
        `SELECT canonical_url FROM documents
         WHERE owner_tenant_id = $1 AND canonical_url = ANY($2::text[])`,
        [auth.tenantId, canonicalList],
      ),
      this.db.query<{ canonical_url: string }>(
        `SELECT canonical_url FROM tenant_document_tombstones
         WHERE tenant_id = $1 AND canonical_url = ANY($2::text[])`,
        [auth.tenantId, canonicalList],
      ),
      this.db.query<{ provider_item_id: string }>(
        `SELECT provider_item_id FROM provider_receipts
         WHERE binding_id = $1 AND provider_item_id = ANY($2::text[])`,
        [bindingId, canonicalList],
      ),
    ]);

    const tombstonedSet = new Set(tombstonesRes.rows.map((row) => row.canonical_url));
    const existingSet = new Set<string>([
      ...docsRes.rows.map((row) => row.canonical_url),
      ...receiptsRes.rows.map((row) => row.provider_item_id),
    ]);

    const newUrls: Array<{ url: string; canonical_url: string }> = [];
    const existingUrls: string[] = [];
    const tombstonedUrls: string[] = [];

    for (const [canonical, raw] of canonicalToRaw.entries()) {
      if (tombstonedSet.has(canonical)) {
        tombstonedUrls.push(canonical);
      } else if (existingSet.has(canonical)) {
        existingUrls.push(canonical);
      } else {
        newUrls.push({ url: raw, canonical_url: canonical });
      }
    }

    return {
      new_urls: newUrls,
      existing_urls: existingUrls,
      tombstoned_urls: tombstonedUrls,
      stats: {
        total: canonicalList.length,
        new: newUrls.length,
        existing: existingUrls.length,
        tombstoned: tombstonedUrls.length,
      },
    };
  }

  async updateSourceProfile(
    auth: McpAuthContext,
    input: ReturnType<typeof updateSourceProfileInputSchema.parse>,
  ) {
    const profileBytes = Buffer.byteLength(JSON.stringify(input.profile), "utf8");
    if (profileBytes > MAX_PROFILE_BYTES) {
      throw new McpToolError("INVALID_PROFILE", "站点画像配置超过 64 KB 上限", false);
    }

    const updated = await this.db.transaction(async (client) => {
      const ctx = await this.lockTenantSourceForLease(client, auth.tenantId, input.source_id);
      this.assertActiveLease(ctx, input.lease_id);

      const currentCfg = isObject(ctx.provider_config) ? { ...ctx.provider_config } : {};
      const currentVersion = typeof currentCfg.profile_version === "number" ? currentCfg.profile_version : 1;
      if (input.expected_version !== currentVersion) {
        throw new McpToolError(
          "PROFILE_VERSION_CONFLICT",
          `站点画像版本冲突：期望 ${input.expected_version}，当前 ${currentVersion}`,
          false,
          { current_version: currentVersion },
        );
      }

      const siteUrl = typeof currentCfg.site_url === "string" ? currentCfg.site_url : "";
      const validatedSite = validatePublicWebUrl(siteUrl);
      if (!validatedSite) {
        throw new McpToolError("INVALID_PROFILE", "来源缺少有效的 site_url，无法校验域名边界", false);
      }
      const baseDomain = validatedSite.registrableDomain;

      // Manual skill protection
      const currentSkillOrigin = currentCfg.skill_origin;
      const incoming: Record<string, unknown> = input.profile as Record<string, unknown>;
      if (currentSkillOrigin === "manual") {
        const triesChangeOrigin = "skill_origin" in incoming && incoming.skill_origin !== "manual";
        const triesChangeSkill = "skill" in incoming && incoming.skill !== currentCfg.skill;
        const triesChangeVersion = "skill_version" in incoming && incoming.skill_version !== currentCfg.skill_version;
        if (triesChangeOrigin || triesChangeSkill || triesChangeVersion) {
          throw new McpToolError(
            "INVALID_PROFILE",
            "人工维护的站点技能（skill_origin=manual）不可被自动覆盖，请写入 skills/_drafts/ 并由人工复核",
            false,
          );
        }
      }

      const nextCfg: Record<string, unknown> = { ...currentCfg };
      const updatedFields: string[] = [];
      const applyField = (key: string, value: unknown) => {
        if (value === null) {
          delete nextCfg[key];
        } else {
          nextCfg[key] = value;
        }
        updatedFields.push(key);
      };

      // Note: site_url is intentionally ignored if present
      let nextSourceName: string | undefined;
      if ("site_name" in incoming) {
        if (incoming.site_name === null) {
          applyField("site_name", null);
          nextSourceName = validatedSite.hostname;
        } else if (typeof incoming.site_name === "string") {
          const normalizedSiteName = incoming.site_name.trim().replace(/\s+/g, " ");
          if (normalizedSiteName.length > 0 && normalizedSiteName.length <= 128) {
            applyField("site_name", normalizedSiteName);
            nextSourceName = normalizedSiteName;
          } else {
            throw new McpToolError("INVALID_PROFILE", "site_name 必须为 1–128 字符的非空字符串", false);
          }
        } else {
          throw new McpToolError("INVALID_PROFILE", "site_name 必须为 1–128 字符的非空字符串", false);
        }
      }

      if ("skill" in incoming) {
        if (incoming.skill === null) {
          applyField("skill", null);
        } else if (typeof incoming.skill === "string" && SKILL_NAME_RE.test(incoming.skill)) {
          applyField("skill", incoming.skill);
        } else {
          throw new McpToolError("INVALID_PROFILE", "skill 格式须匹配 [a-z0-9][a-z0-9-]{0,63}", false);
        }
      }

      if ("skill_version" in incoming) {
        if (incoming.skill_version === null) {
          applyField("skill_version", null);
        } else if (typeof incoming.skill_version === "string" && SEMVER_RE.test(incoming.skill_version)) {
          applyField("skill_version", incoming.skill_version);
        } else {
          throw new McpToolError("INVALID_PROFILE", "skill_version 须符合 semver 格式（如 1.0.0）", false);
        }
      }

      if ("skill_origin" in incoming) {
        if (incoming.skill_origin === null) {
          applyField("skill_origin", null);
        } else if (incoming.skill_origin === "auto" || incoming.skill_origin === "manual") {
          applyField("skill_origin", incoming.skill_origin);
        } else {
          throw new McpToolError("INVALID_PROFILE", "skill_origin 仅支持 auto 或 manual", false);
        }
      }

      if ("allowed_hosts" in incoming) {
        if (incoming.allowed_hosts === null) {
          applyField("allowed_hosts", [validatedSite.hostname, baseDomain]);
        } else if (Array.isArray(incoming.allowed_hosts) && incoming.allowed_hosts.length > 0 && incoming.allowed_hosts.length <= 20) {
          const cleanHosts: string[] = [];
          for (const rawHost of incoming.allowed_hosts) {
            if (typeof rawHost !== "string") {
              throw new McpToolError("INVALID_PROFILE", "allowed_hosts 元素必须为字符串", false);
            }
            const safeHost = validateSameRegistrableHost(rawHost, baseDomain);
            if (!safeHost) {
              throw new McpToolError(
                "HOST_NOT_ALLOWED",
                `allowed_hosts 包含非法或跨注册域的域名：${rawHost}`,
                false,
                { host: rawHost, base_domain: baseDomain },
              );
            }
            cleanHosts.push(safeHost);
          }
          applyField("allowed_hosts", Array.from(new Set(cleanHosts)));
        } else {
          throw new McpToolError("INVALID_PROFILE", "allowed_hosts 须为 1–20 个有效域名", false);
        }
      }

      if ("encoding" in incoming) {
        if (incoming.encoding === null) {
          applyField("encoding", null);
        } else if (typeof incoming.encoding === "string" && /^[A-Za-z0-9_-]{2,32}$/.test(incoming.encoding.trim())) {
          applyField("encoding", incoming.encoding.trim().toLowerCase());
        } else {
          throw new McpToolError("INVALID_PROFILE", "encoding 格式无效", false);
        }
      }

      if ("strategy" in incoming) {
        if (incoming.strategy === null) {
          applyField("strategy", null);
        } else if (
          Array.isArray(incoming.strategy)
          && incoming.strategy.length > 0
          && incoming.strategy.every((item) => typeof item === "string" && VALID_STRATEGIES.has(item))
        ) {
          applyField("strategy", Array.from(new Set(incoming.strategy)));
        } else {
          throw new McpToolError("INVALID_PROFILE", "strategy 仅支持 rss / list / daily_archive / browser", false);
        }
      }

      if ("rss" in incoming) {
        if (incoming.rss === null) {
          applyField("rss", null);
        } else if (isObject(incoming.rss) && typeof incoming.rss.url === "string") {
          const validRss = validateSameRegistrableUrl(incoming.rss.url, baseDomain);
          if (!validRss) {
            throw new McpToolError("HOST_NOT_ALLOWED", `rss.url 必须与来源同注册域：${incoming.rss.url}`, false);
          }
          const itemLimit = typeof incoming.rss.item_limit === "number" && Number.isFinite(incoming.rss.item_limit)
            ? Math.min(200, Math.max(1, Math.trunc(incoming.rss.item_limit)))
            : 50;
          applyField("rss", { url: validRss.url.toString(), item_limit: itemLimit });
        } else {
          throw new McpToolError("INVALID_PROFILE", "rss 必须包含有效的 url", false);
        }
      }

      if ("channels" in incoming) {
        if (incoming.channels === null) {
          applyField("channels", []);
        } else if (Array.isArray(incoming.channels) && incoming.channels.length <= 50) {
          const cleanChannels: Array<Record<string, unknown>> = [];
          for (const rawChannel of incoming.channels) {
            if (!isObject(rawChannel) || typeof rawChannel.key !== "string" || typeof rawChannel.list_url !== "string") {
              throw new McpToolError("INVALID_PROFILE", "channels 每项必须包含 key 与 list_url", false);
            }
            const validListUrl = validateSameRegistrableUrl(rawChannel.list_url, baseDomain);
            if (!validListUrl) {
              throw new McpToolError(
                "HOST_NOT_ALLOWED",
                `channels.list_url 必须与来源同注册域：${rawChannel.list_url}`,
                false,
              );
            }
            const maxPages = typeof rawChannel.max_pages === "number" && Number.isFinite(rawChannel.max_pages)
              ? Math.min(10, Math.max(1, Math.trunc(rawChannel.max_pages)))
              : 2;
            cleanChannels.push({
              key: rawChannel.key.trim().slice(0, 64),
              name: typeof rawChannel.name === "string" ? rawChannel.name.trim().slice(0, 128) : rawChannel.key.trim().slice(0, 64),
              list_url: validListUrl.url.toString(),
              max_pages: maxPages,
            });
          }
          applyField("channels", cleanChannels);
        } else {
          throw new McpToolError("INVALID_PROFILE", "channels 须为数组且最多 50 项", false);
        }
      }

      if ("daily_archive" in incoming) {
        if (incoming.daily_archive === null) {
          applyField("daily_archive", null);
        } else if (isObject(incoming.daily_archive) && typeof incoming.daily_archive.url_template === "string") {
          const sampleUrl = incoming.daily_archive.url_template
            .replace(/\{yyyy\}/gi, "2026")
            .replace(/\{mm\}/gi, "01")
            .replace(/\{dd\}/gi, "01");
          const validTemplate = validateSameRegistrableUrl(sampleUrl, baseDomain);
          if (!validTemplate) {
            throw new McpToolError(
              "HOST_NOT_ALLOWED",
              `daily_archive.url_template 必须与来源同注册域：${incoming.daily_archive.url_template}`,
              false,
            );
          }
          const lookbackDays = typeof incoming.daily_archive.lookback_days === "number" && Number.isFinite(incoming.daily_archive.lookback_days)
            ? Math.min(30, Math.max(1, Math.trunc(incoming.daily_archive.lookback_days)))
            : 2;
          applyField("daily_archive", {
            url_template: incoming.daily_archive.url_template.trim().slice(0, 512),
            lookback_days: lookbackDays,
          });
        } else {
          throw new McpToolError("INVALID_PROFILE", "daily_archive 必须包含有效的 url_template", false);
        }
      }

      if ("detail" in incoming) {
        if (incoming.detail === null) {
          applyField("detail", {});
        } else if (isObject(incoming.detail)) {
          const cleanDetail: Record<string, string[]> = {};
          const detailKeys = ["title", "meta", "summary", "content", "remove", "unwrap"];
          for (const key of detailKeys) {
            if (!(key in incoming.detail)) continue;
            const rawList = incoming.detail[key];
            if (!Array.isArray(rawList)) {
              throw new McpToolError("INVALID_PROFILE", `detail.${key} 必须为选择器字符串数组`, false);
            }
            const maxLen = key === "remove" || key === "unwrap" ? 50 : 20;
            if (rawList.length > maxLen) {
              throw new McpToolError("INVALID_PROFILE", `detail.${key} 最多允许 ${maxLen} 项`, false);
            }
            const sanitized: string[] = [];
            for (const selector of rawList) {
              if (typeof selector !== "string" || !selector.trim() || selector.length > 200) {
                throw new McpToolError("INVALID_PROFILE", `detail.${key} 每项选择器须为 1–200 字符`, false);
              }
              sanitized.push(selector.trim());
            }
            cleanDetail[key] = sanitized;
          }
          applyField("detail", cleanDetail);
        } else {
          throw new McpToolError("INVALID_PROFILE", "detail 必须为对象", false);
        }
      }

      if ("rate_limit" in incoming) {
        if (incoming.rate_limit === null) {
          applyField("rate_limit", null);
        } else if (isObject(incoming.rate_limit)) {
          const minIntervalMs = typeof incoming.rate_limit.min_interval_ms === "number" && Number.isFinite(incoming.rate_limit.min_interval_ms)
            ? Math.min(60_000, Math.max(500, Math.trunc(incoming.rate_limit.min_interval_ms)))
            : 1500;
          const maxPagesPerRun = typeof incoming.rate_limit.max_pages_per_run === "number" && Number.isFinite(incoming.rate_limit.max_pages_per_run)
            ? Math.min(200, Math.max(1, Math.trunc(incoming.rate_limit.max_pages_per_run)))
            : 20;
          const maxDetailsPerRun = typeof incoming.rate_limit.max_details_per_run === "number" && Number.isFinite(incoming.rate_limit.max_details_per_run)
            ? Math.min(200, Math.max(1, Math.trunc(incoming.rate_limit.max_details_per_run)))
            : 50;
          applyField("rate_limit", {
            min_interval_ms: minIntervalMs,
            max_pages_per_run: maxPagesPerRun,
            max_details_per_run: maxDetailsPerRun,
          });
        } else {
          throw new McpToolError("INVALID_PROFILE", "rate_limit 必须为对象", false);
        }
      }

      const nextVersion = currentVersion + 1;
      nextCfg.profile_version = nextVersion;
      nextCfg.profile_status = "ready";

      if (Buffer.byteLength(JSON.stringify(nextCfg), "utf8") > MAX_PROFILE_BYTES) {
        throw new McpToolError("INVALID_PROFILE", "合并后的站点画像超过 64 KB 上限", false);
      }

      await client.query(
        `UPDATE source_provider_bindings
         SET provider_config = $2::jsonb, updated_at = now()
         WHERE id = $1`,
        [ctx.binding_id, JSON.stringify(nextCfg)],
      );

      if (nextSourceName !== undefined && ctx.platform === "web_site") {
        await client.query(
          `UPDATE sources
           SET name = $2, updated_at = now()
           WHERE id = $1 AND platform = 'web_site'`,
          [ctx.source_id, nextSourceName],
        );
      }

      return {
        source_id: input.source_id,
        previous_version: currentVersion,
        profile_version: nextVersion,
        profile_status: "ready" as const,
        site_name: typeof nextCfg.site_name === "string" ? nextCfg.site_name : null,
        skill_origin: typeof nextCfg.skill_origin === "string" ? nextCfg.skill_origin : null,
        updated_fields: updatedFields,
      };
    });

    await this.authAudit.record({
      eventType: "source_profile.updated",
      tenantId: auth.tenantId,
      meta: { ipAddress: auth.ipAddress, userAgent: "mcp" },
      detail: {
        source_id: updated.source_id,
        service_token_id: auth.tokenId,
        site_name: updated.site_name,
        skill_origin: updated.skill_origin,
        updated_fields: updated.updated_fields,
        old_version: updated.previous_version,
        new_version: updated.profile_version,
      },
    });

    return {
      source_id: updated.source_id,
      site_name: updated.site_name,
      profile_version: updated.profile_version,
      profile_status: updated.profile_status,
      updated_fields: updated.updated_fields,
    };
  }

  async ingestArticles(
    auth: McpAuthContext,
    input: ReturnType<typeof ingestArticlesInputSchema.parse>,
  ) {
    if (input.articles.length > MAX_ARTICLES_PER_BATCH) {
      throw new McpToolError(
        "ARTICLE_LIMIT_EXCEEDED",
        `单批最多提交 ${MAX_ARTICLES_PER_BATCH} 篇文章，当前为 ${input.articles.length} 篇`,
        false,
        { max_articles: MAX_ARTICLES_PER_BATCH },
      );
    }
    if (Buffer.byteLength(JSON.stringify(input.articles), "utf8") > MAX_BATCH_BYTES) {
      throw new McpToolError("PAYLOAD_TOO_LARGE", "单次入库请求体超过 8 MB 上限", false);
    }

    const ctx = await this.loadTenantSourceContext(auth.tenantId, input.source_id);
    if (!ctx.source_enabled || !ctx.tenant_enabled) {
      throw new McpToolError("SOURCE_DISABLED", "该来源已停用", false, { source_id: input.source_id });
    }
    this.assertActiveLease(ctx, input.lease_id);

    const cfg = isObject(ctx.provider_config) ? ctx.provider_config : {};
    const allowedHosts = Array.isArray(cfg.allowed_hosts)
      ? cfg.allowed_hosts.filter((h): h is string => typeof h === "string" && h.trim().length > 0)
      : [];
    if (!allowedHosts.length && typeof cfg.site_url === "string") {
      const site = validatePublicWebUrl(cfg.site_url);
      if (site) allowedHosts.push(site.hostname, site.registrableDomain);
    }

    const results: Array<{
      external_id: string | null;
      url: string;
      document_id: string | null;
      outcome: "created" | "updated" | "duplicated" | "ignored" | "failed";
      content_version: number | null;
      reason: string | null;
    }> = [];
    const stats = { created: 0, updated: 0, duplicated: 0, ignored: 0, failed: 0 };
    const summaryCandidates: ArticleSummaryCandidate[] = [];

    for (const article of input.articles) {
      const externalId = article.external_id?.trim() || null;
      const rawUrl = article.url.trim();
      const failItem = (reason: string) => {
        stats.failed += 1;
        results.push({
          external_id: externalId,
          url: rawUrl,
          document_id: null,
          outcome: "failed",
          content_version: null,
          reason,
        });
      };

      const validatedUrl = validatePublicWebUrl(rawUrl);
      if (!validatedUrl || !isHostAllowedByWhitelist(validatedUrl.hostname, allowedHosts)) {
        failItem("HOST_NOT_ALLOWED");
        continue;
      }

      const title = article.title.replace(/\s+/g, " ").trim();
      if (!title || title.length > 512) {
        failItem("INVALID_ARGUMENT");
        continue;
      }

      let publishedAt: Date | undefined;
      if (article.published_at) {
        const parsedDate = parseIsoDateStrict(article.published_at);
        if (!parsedDate || parsedDate.getTime() > Date.now() + 86_400_000) {
          failItem("INVALID_PUBLISHED_AT");
          continue;
        }
        publishedAt = parsedDate;
      }

      const contentHtml = article.content_html?.trim() ?? "";
      const contentMarkdown = article.content_markdown?.trim() ?? "";
      if (!contentHtml && !contentMarkdown) {
        failItem("EMPTY_CONTENT");
        continue;
      }
      if (
        Buffer.byteLength(contentHtml, "utf8") + Buffer.byteLength(contentMarkdown, "utf8")
        > MAX_SINGLE_ARTICLE_BYTES
      ) {
        failItem("PAYLOAD_TOO_LARGE");
        continue;
      }

      const cleanMetadata: Record<string, unknown> = { ingest_via: "mcp" };
      if (isObject(article.metadata)) {
        for (const [key, value] of Object.entries(article.metadata)) {
          if (ALLOWED_ARTICLE_METADATA_KEYS.has(key) && value !== undefined) {
            cleanMetadata[key] = value;
          }
        }
      }

      const canonicalUrl = canonicalizeUrl(validatedUrl.url.toString());
      try {
        const ingested = await this.db.transaction(async (client) => {
          const outcome = await this.ingestWriter.ingestOne(
            client,
            {
              source_id: ctx.source_id,
              source_name: ctx.source_name,
              platform: ctx.platform,
              binding_id: ctx.binding_id,
              provider: ctx.provider,
            },
            {
              providerItemId: externalId || canonicalUrl,
              providerSourceId: ctx.provider_source_id,
              title,
              author: article.author?.trim() || undefined,
              url: canonicalUrl,
              publishedAt,
              contentHtml,
              contentMarkdown,
              metadata: cleanMetadata,
              raw: {
                external_id: externalId,
                url: rawUrl,
                title,
                author: article.author ?? null,
                published_at: publishedAt?.toISOString() ?? null,
                metadata: cleanMetadata,
              },
            },
            {
              ownerTenantId: auth.tenantId,
              sanitizeHtml: true,
              autoGenerateMarkdown: true,
            },
          );

          if (outcome.outcome !== "ignored" && publishedAt) {
            await client.query(
              `UPDATE sources
               SET last_document_at = COALESCE(
                 GREATEST(last_document_at, $2::timestamptz), last_document_at, $2::timestamptz
               ), updated_at = now()
               WHERE id = $1`,
              [ctx.source_id, publishedAt],
            );
          }
          return outcome;
        });

        stats[ingested.outcome] += 1;
        if (ingested.summaryCandidate) {
          summaryCandidates.push(ingested.summaryCandidate);
        }
        results.push({
          external_id: externalId,
          url: ingested.canonicalUrl,
          document_id: ingested.documentId,
          outcome: ingested.outcome,
          content_version: ingested.contentVersion,
          reason: null,
        });
      } catch (error) {
        this.logger.warn(`MCP ingest article failed (${rawUrl}): ${error instanceof Error ? error.message : String(error)}`);
        failItem("INTERNAL");
      }
    }

    if (stats.created > 0) {
      await this.db.query(
        `UPDATE sources
         SET sync_lease_created = COALESCE(sync_lease_created, 0) + $2,
             updated_at = now()
         WHERE id = $1 AND sync_lease_owner = $3`,
        [ctx.source_id, stats.created, input.lease_id],
      );
    }

    if (summaryCandidates.length > 0) {
      void this.articleSummaries
        .generateAndStoreMany(summaryCandidates, 3)
        .catch((error) => {
          this.logger.warn(`Async MCP article summary generation failed: ${String(error)}`);
        });
    }

    return { results, stats };
  }

  async completeSourceSync(
    auth: McpAuthContext,
    input: ReturnType<typeof completeSourceSyncInputSchema.parse>,
  ) {
    let cursorPublishedAt: Date | null = null;
    if (input.cursor?.last_seen_published_at) {
      const parsed = parseIsoDateStrict(input.cursor.last_seen_published_at);
      if (!parsed) {
        throw new McpToolError("INVALID_ARGUMENT", "cursor.last_seen_published_at 不是有效的 ISO 时间", false);
      }
      cursorPublishedAt = parsed;
    }

    return this.db.transaction(async (client) => {
      const ctx = await this.lockTenantSourceForLease(client, auth.tenantId, input.source_id);
      this.assertActiveLease(ctx, input.lease_id);

      const nextPollAt = computeMcpCompleteNextPoll(
        ctx.poll_interval_sec,
        input.status,
        input.next_poll_at,
      );
      const lastSyncCreated = Math.max(0, Number(ctx.sync_lease_created ?? 0));

      await client.query(
        `UPDATE sources
         SET sync_lease_owner = NULL,
             sync_lease_started_at = NULL,
             sync_lease_until = NULL,
             sync_lease_created = 0,
             next_poll_at = $2,
             last_document_at = COALESCE(
               GREATEST(last_document_at, $3::timestamptz), last_document_at, $3::timestamptz
             ),
             updated_at = now()
         WHERE id = $1`,
        [ctx.source_id, nextPollAt, cursorPublishedAt],
      );

      await client.query(
        `INSERT INTO ingestion_cursors(
           binding_id, cursor_type, last_seen_published_at, last_successful_poll_at,
           consecutive_failures, updated_at
         ) VALUES($1, 'published_at', $2, now(), 0, now())
         ON CONFLICT(binding_id) DO UPDATE SET
           last_seen_published_at = COALESCE(
             GREATEST(ingestion_cursors.last_seen_published_at, EXCLUDED.last_seen_published_at),
             ingestion_cursors.last_seen_published_at,
             EXCLUDED.last_seen_published_at
           ),
           last_successful_poll_at = now(),
           consecutive_failures = 0,
           updated_at = now()`,
        [ctx.binding_id, cursorPublishedAt],
      );

      const lastError = input.status === "partial" ? (input.message?.slice(0, 1000) ?? null) : null;
      await client.query(
        `UPDATE source_provider_bindings
         SET status = 'active',
             last_success_at = now(),
             last_sync_created = $3,
             last_error = $2,
             updated_at = now()
         WHERE id = $1`,
        [ctx.binding_id, lastError, lastSyncCreated],
      );

      return {
        accepted: true,
        source_id: ctx.source_id,
        binding_status: "active",
        next_poll_at: nextPollAt.toISOString(),
        lease_released: true,
      };
    });
  }

  async reportSourceError(
    auth: McpAuthContext,
    input: ReturnType<typeof reportSourceErrorInputSchema.parse>,
  ) {
    return this.db.transaction(async (client) => {
      const ctx = await this.lockTenantSourceForLease(client, auth.tenantId, input.source_id);
      this.assertActiveLease(ctx, input.lease_id);

      const cursorRes = await client.query<{ consecutive_failures: number }>(
        `INSERT INTO ingestion_cursors(binding_id, cursor_type, last_error_at, consecutive_failures, updated_at)
         VALUES($1, 'published_at', now(), 1, now())
         ON CONFLICT(binding_id) DO UPDATE SET
           last_error_at = now(),
           consecutive_failures = ingestion_cursors.consecutive_failures + 1,
           updated_at = now()
         RETURNING consecutive_failures`,
        [ctx.binding_id],
      );
      const consecutiveFailures = Number(cursorRes.rows[0]?.consecutive_failures ?? 1);
      const { backoffSec, bindingStatus } = computeMcpErrorBackoff(
        input.kind,
        consecutiveFailures,
        input.retry_after_sec,
      );
      const nextPollAt = new Date(Date.now() + backoffSec * 1000);

      await client.query(
        `UPDATE source_provider_bindings
         SET status = $2,
             last_error_at = now(),
             last_error = $3,
             updated_at = now()
         WHERE id = $1`,
        [ctx.binding_id, bindingStatus, input.message.slice(0, 1000)],
      );

      await client.query(
        `UPDATE sources
         SET sync_lease_owner = NULL,
             sync_lease_started_at = NULL,
             sync_lease_until = NULL,
             sync_lease_created = 0,
             next_poll_at = $2,
             updated_at = now()
         WHERE id = $1`,
        [ctx.source_id, nextPollAt],
      );

      return {
        accepted: true,
        binding_status: bindingStatus,
        next_poll_at: nextPollAt.toISOString(),
        consecutive_failures: consecutiveFailures,
      };
    });
  }

  async searchDocuments(
    auth: McpAuthContext,
    input: ReturnType<typeof searchDocumentsInputSchema.parse>,
  ) {
    const limit = input.limit ?? 20;
    const values: unknown[] = [auth.tenantId];
    const where: string[] = [
      `(d.owner_tenant_id = $1 OR (d.owner_tenant_id IS NULL AND ts.id IS NOT NULL))`,
      `NOT EXISTS (SELECT 1 FROM tenant_document_exclusions ex WHERE ex.tenant_id = $1 AND ex.document_id = d.id)`,
    ];
    if (input.source_id) {
      values.push(input.source_id);
      where.push(`d.source_id = $${values.length}`);
    }
    if (input.published_after) {
      const parsed = parseIsoDateStrict(input.published_after);
      if (!parsed) {
        throw new McpToolError("INVALID_ARGUMENT", "published_after 不是有效的 ISO 时间", false);
      }
      values.push(parsed);
      where.push(`d.published_at >= $${values.length}`);
    }
    if (input.query?.trim()) {
      values.push(`%${input.query.trim()}%`);
      const p = `$${values.length}`;
      where.push(`(d.title ILIKE ${p} OR d.content_markdown ILIKE ${p})`);
    }
    values.push(limit);
    const limitParam = `$${values.length}`;

    const result = await this.db.query<{
      document_id: string;
      source_id: string;
      title: string;
      url: string;
      published_at: Date | string | null;
      content_version: number;
      summary: string | null;
    }>(
      `SELECT d.id AS document_id,
              d.source_id,
              d.title,
              d.canonical_url AS url,
              d.published_at,
              d.content_version,
              d.summary
       FROM documents d
       LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
       WHERE ${where.join(" AND ")}
       ORDER BY d.published_at DESC NULLS LAST, d.first_seen_at DESC
       LIMIT ${limitParam}`,
      values,
    );

    return {
      documents: result.rows.map((row) => ({
        document_id: row.document_id,
        source_id: row.source_id,
        title: row.title,
        url: row.url,
        published_at: toIso(row.published_at),
        content_version: row.content_version,
        summary: row.summary,
      })),
    };
  }

  async getDocument(
    auth: McpAuthContext,
    input: ReturnType<typeof getDocumentInputSchema.parse>,
  ) {
    const result = await this.db.query<{
      id: string;
      source_id: string;
      title: string;
      author: string | null;
      canonical_url: string;
      published_at: Date | string | null;
      content_version: number;
      summary: string | null;
      content_markdown: string | null;
      metadata: Record<string, unknown> | null;
    }>(
      `SELECT d.id, d.source_id, d.title, d.author, d.canonical_url,
              d.published_at, d.content_version, d.summary, d.content_markdown, d.metadata
       FROM documents d
       LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
       WHERE d.id = $2
         AND (d.owner_tenant_id = $1 OR (d.owner_tenant_id IS NULL AND ts.id IS NOT NULL))
         AND NOT EXISTS (
           SELECT 1 FROM tenant_document_exclusions ex
           WHERE ex.tenant_id = $1 AND ex.document_id = d.id
         )
       LIMIT 1`,
      [auth.tenantId, input.document_id],
    );
    if (!result.rowCount) {
      throw new McpToolError("INVALID_ARGUMENT", "文章不存在或无权访问", false, { document_id: input.document_id });
    }
    const row = result.rows[0];
    let contentMarkdown: string | undefined;
    if (input.include_content) {
      const raw = row.content_markdown ?? "";
      contentMarkdown = Buffer.byteLength(raw, "utf8") > MAX_DOCUMENT_CONTENT_BYTES
        ? Buffer.from(raw, "utf8").subarray(0, MAX_DOCUMENT_CONTENT_BYTES).toString("utf8")
        : raw;
    }

    return {
      document: {
        document_id: row.id,
        source_id: row.source_id,
        title: row.title,
        author: row.author,
        url: row.canonical_url,
        published_at: toIso(row.published_at),
        content_version: row.content_version,
        summary: row.summary,
        metadata: row.metadata ?? {},
        ...(input.include_content ? { content_markdown: contentMarkdown } : {}),
      },
    };
  }

  private async lockTenantSourceForLease(
    client: PoolClient,
    tenantId: string,
    sourceId: string,
  ): Promise<SourceBindingContextRow> {
    const res = await client.query<SourceBindingContextRow>(
      `SELECT s.id AS source_id,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS source_name,
              s.platform,
              s.enabled AS source_enabled,
              ts.enabled AS tenant_enabled,
              s.poll_interval_sec,
              s.sync_lease_owner,
              s.sync_lease_started_at,
              s.sync_lease_until,
              COALESCE(s.sync_lease_created, 0) AS sync_lease_created,
              b.id AS binding_id,
              b.provider,
              b.provider_source_id,
              b.status AS binding_status,
              b.provider_config
       FROM sources s
       JOIN tenant_sources ts ON ts.source_id = s.id AND ts.tenant_id = $1
       JOIN source_provider_bindings b ON b.source_id = s.id AND b.enabled AND b.provider = 'mcp'
       WHERE s.id = $2
       FOR UPDATE OF s`,
      [tenantId, sourceId],
    );
    if (!res.rowCount) {
      throw new McpToolError("SOURCE_NOT_LINKED", "当前工作空间未订阅该来源或非 MCP 来源", false, { source_id: sourceId });
    }
    return res.rows[0];
  }

  private async loadTenantSourceContext(
    tenantId: string,
    sourceId: string,
  ): Promise<SourceBindingContextRow> {
    const res = await this.db.query<SourceBindingContextRow>(
      `SELECT s.id AS source_id,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS source_name,
              s.platform,
              s.enabled AS source_enabled,
              ts.enabled AS tenant_enabled,
              s.poll_interval_sec,
              s.sync_lease_owner,
              s.sync_lease_started_at,
              s.sync_lease_until,
              COALESCE(s.sync_lease_created, 0) AS sync_lease_created,
              b.id AS binding_id,
              b.provider,
              b.provider_source_id,
              b.status AS binding_status,
              b.provider_config
       FROM sources s
       JOIN tenant_sources ts ON ts.source_id = s.id AND ts.tenant_id = $1
       JOIN source_provider_bindings b ON b.source_id = s.id AND b.enabled AND b.provider = 'mcp'
       WHERE s.id = $2
       LIMIT 1`,
      [tenantId, sourceId],
    );
    if (!res.rowCount) {
      throw new McpToolError("SOURCE_NOT_LINKED", "当前工作空间未订阅该来源或非 MCP 来源", false, { source_id: sourceId });
    }
    return res.rows[0];
  }

  private assertActiveLease(ctx: SourceBindingContextRow, leaseId: string | undefined) {
    if (!leaseId?.trim()) {
      throw new McpToolError("LEASE_REQUIRED", "必须提供有效的 lease_id", false, { source_id: ctx.source_id });
    }
    const untilMs = ctx.sync_lease_until
      ? (ctx.sync_lease_until instanceof Date
          ? ctx.sync_lease_until.getTime()
          : Date.parse(String(ctx.sync_lease_until)))
      : 0;
    const nowMs = Date.now();
    if (!ctx.sync_lease_owner || ctx.sync_lease_owner !== leaseId) {
      const leaseActive = Boolean(ctx.sync_lease_owner) && Number.isFinite(untilMs) && untilMs > nowMs;
      throw new McpToolError(
        "LEASE_MISMATCH",
        leaseActive
          ? "租约归属不匹配，当前来源正被其他活跃租约持有，请等待租约到期后再领取"
          : "租约归属不匹配，当前无有效租约，请重新领取来源",
        true,
        {
          source_id: ctx.source_id,
          lease_active: leaseActive,
          ...(leaseActive
            ? {
                lease_expires_at: new Date(untilMs).toISOString(),
                retry_after_sec: Math.max(1, Math.ceil((untilMs - nowMs) / 1000)),
              }
            : {}),
        },
      );
    }
    if (!Number.isFinite(untilMs) || untilMs <= nowMs) {
      throw new McpToolError("LEASE_EXPIRED", "租约已过期，请重新领取来源", true, { source_id: ctx.source_id });
    }
  }
}
