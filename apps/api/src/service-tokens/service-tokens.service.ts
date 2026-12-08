import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { AuthAuditService } from "../auth/auth.audit.service";
import { sealAuthSecret, unsealAuthSecret } from "../auth/auth.crypto";
import { RequestMeta } from "../auth/auth.types";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import { CreateServiceTokenDto } from "./service-tokens.dto";
import {
  AuthenticateServiceTokenResult,
  CreateServiceTokenResponse,
  isValidServiceTokenScope,
  RevealServiceTokenResponse,
  ServiceTokenPublicView,
  ServiceTokenScope,
} from "./service-tokens.types";

export const MAX_ACTIVE_TOKENS_PER_TENANT = 20;
export const DEFAULT_TOKEN_EXPIRY_DAYS: number | null = null;
export const FALLBACK_ROTATE_EXPIRY_DAYS = 90;
export const MIN_TOKEN_EXPIRY_DAYS = 1;
export const MAX_TOKEN_EXPIRY_DAYS = 365;
const TOKEN_FORMAT_RE = /^mcp_[A-Za-z0-9_-]{36,60}$/;

interface ServiceTokenRow {
  id: string;
  tenant_id: string;
  name: string;
  token_prefix: string;
  has_ciphertext?: boolean;
  scopes: unknown;
  expires_at: Date | string | null;
  last_used_at: Date | string | null;
  revoked_at: Date | string | null;
  created_by_user_id: string | null;
  created_at: Date | string;
}

interface AuthLookupRow {
  id: string;
  tenant_id: string;
  scopes: unknown;
  expires_at: Date | string | null;
  revoked_at: Date | string | null;
  tenant_disabled: boolean;
}

export function hashServiceToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function generateServiceTokenMaterial() {
  const raw = `mcp_${randomBytes(32).toString("base64url")}`;
  return {
    raw,
    hash: hashServiceToken(raw),
    prefix: raw.slice(0, 12),
  };
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function normalizeStoredScopes(raw: unknown): ServiceTokenScope[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isValidServiceTokenScope);
}

function toPublicView(row: ServiceTokenRow): ServiceTokenPublicView {
  const now = Date.now();
  const revokedAt = toIso(row.revoked_at);
  const expiresAt = toIso(row.expires_at);
  const isExpired = Boolean(expiresAt && Date.parse(expiresAt) <= now);
  const status: ServiceTokenPublicView["status"] = revokedAt
    ? "revoked"
    : isExpired
      ? "expired"
      : "active";
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    name: row.name,
    token_prefix: row.token_prefix,
    scopes: normalizeStoredScopes(row.scopes),
    expires_at: expiresAt,
    last_used_at: toIso(row.last_used_at),
    revoked_at: revokedAt,
    status,
    can_copy: status === "active" && Boolean(row.has_ciphertext),
    created_by_user_id: row.created_by_user_id,
    created_at: toIso(row.created_at) ?? new Date().toISOString(),
  };
}

@Injectable()
export class ServiceTokensService {
  private readonly logger = new Logger(ServiceTokensService.name);

  constructor(
    private readonly db: PostgresService,
    private readonly audit: AuthAuditService,
  ) {}

  async list(tenantId: string): Promise<{ items: ServiceTokenPublicView[] }> {
    const result = await this.db.query<ServiceTokenRow>(
      `SELECT id, tenant_id, name, token_prefix,
              (token_ciphertext IS NOT NULL) AS has_ciphertext,
              scopes, expires_at, last_used_at,
              revoked_at, created_by_user_id, created_at
       FROM service_tokens
       WHERE tenant_id = $1
       ORDER BY created_at DESC`,
      [tenantId],
    );
    return { items: result.rows.map(toPublicView) };
  }

  async create(
    tenantId: string,
    dto: CreateServiceTokenDto,
    actorUserId?: string,
    meta?: RequestMeta,
  ): Promise<CreateServiceTokenResponse> {
    const name = this.validateName(dto.name);
    const scopes = this.validateScopes(dto.scopes);
    const expiresInDays = this.validateExpiryDays(dto.expiresInDays);
    const expiresAt =
      expiresInDays === null ? null : new Date(Date.now() + expiresInDays * 86_400_000);
    const material = generateServiceTokenMaterial();
    const id = createId("stk");

    const row = await this.db.transaction(async (client) => {
      const countRes = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count
         FROM service_tokens
         WHERE tenant_id = $1
           AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > now())`,
        [tenantId],
      );
      if ((countRes.rows[0]?.count ?? 0) >= MAX_ACTIVE_TOKENS_PER_TENANT) {
        throw new ConflictException({
          code: "TOKEN_LIMIT_REACHED",
          message: `每个工作空间最多创建 ${MAX_ACTIVE_TOKENS_PER_TENANT} 个有效服务令牌`,
        });
      }

      const inserted = await client.query<ServiceTokenRow>(
        `INSERT INTO service_tokens(
           id, tenant_id, name, token_prefix, token_hash, token_ciphertext, scopes, expires_at, created_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
         RETURNING id, tenant_id, name, token_prefix, scopes, expires_at, last_used_at,
                   revoked_at, created_by_user_id, created_at`,
        [
          id,
          tenantId,
          name,
          material.prefix,
          material.hash,
          sealAuthSecret(material.raw),
          JSON.stringify(scopes),
          expiresAt,
          actorUserId ?? null,
        ],
      );
      return inserted.rows[0];
    });

    await this.audit.record({
      eventType: "service_token.created",
      tenantId,
      actorUserId: actorUserId ?? null,
      meta,
      detail: {
        id: row.id,
        name,
        prefix: material.prefix,
        scopes,
        expires_at: toIso(row.expires_at),
      },
    });

    return {
      id: row.id,
      name: row.name,
      token: material.raw,
      token_prefix: row.token_prefix,
      scopes,
      expires_at: toIso(row.expires_at),
      created_at: toIso(row.created_at) ?? new Date().toISOString(),
    };
  }

  async revoke(
    tenantId: string,
    id: string,
    actorUserId?: string,
    meta?: RequestMeta,
    reason = "manual",
  ) {
    const existing = await this.db.query<{
      id: string;
      name: string;
      token_prefix: string;
      revoked_at: Date | string | null;
    }>(
      `SELECT id, name, token_prefix, revoked_at
       FROM service_tokens
       WHERE id = $1 AND tenant_id = $2`,
      [id, tenantId],
    );
    if (!existing.rowCount) {
      throw new NotFoundException({
        code: "TOKEN_NOT_FOUND",
        message: "服务令牌不存在或不属于当前工作空间",
      });
    }
    const prev = existing.rows[0];
    await this.db.query(
      `DELETE FROM service_tokens
       WHERE id = $1 AND tenant_id = $2`,
      [id, tenantId],
    );
    const deletedAt = new Date().toISOString();
    await this.audit.record({
      eventType: "service_token.revoked",
      tenantId,
      actorUserId: actorUserId ?? null,
      meta,
      detail: {
        id,
        name: prev.name,
        prefix: prev.token_prefix,
        reason,
        hard_deleted: true,
      },
    });
    return {
      deleted: true,
      revoked: true,
      id,
      deleted_at: deletedAt,
      revoked_at: deletedAt,
    };
  }

  async rotate(
    tenantId: string,
    id: string,
    actorUserId?: string,
    meta?: RequestMeta,
  ): Promise<CreateServiceTokenResponse> {
    const material = generateServiceTokenMaterial();
    const newId = createId("stk");

    const { created, prev } = await this.db.transaction(async (client) => {
      const existing = await client.query<ServiceTokenRow>(
        `SELECT id, tenant_id, name, token_prefix, scopes, expires_at, last_used_at,
                revoked_at, created_by_user_id, created_at
         FROM service_tokens
         WHERE id = $1 AND tenant_id = $2
         FOR UPDATE`,
        [id, tenantId],
      );
      if (!existing.rowCount) {
        throw new NotFoundException({
          code: "TOKEN_NOT_FOUND",
          message: "服务令牌不存在或不属于当前工作空间",
        });
      }
      const oldRow = existing.rows[0];
      if (oldRow.revoked_at) {
        throw new BadRequestException({
          code: "TOKEN_ALREADY_REVOKED",
          message: "已吊销的服务令牌无法轮换，请重新创建",
        });
      }
      const scopes = normalizeStoredScopes(oldRow.scopes);
      const expiresAt = this.resolveRotatedExpiry(oldRow);
      await client.query(
        `DELETE FROM service_tokens
         WHERE id = $1 AND tenant_id = $2`,
        [id, tenantId],
      );
      const inserted = await client.query<ServiceTokenRow>(
        `INSERT INTO service_tokens(
           id, tenant_id, name, token_prefix, token_hash, token_ciphertext, scopes, expires_at, created_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
         RETURNING id, tenant_id, name, token_prefix, scopes, expires_at, last_used_at,
                   revoked_at, created_by_user_id, created_at`,
        [
          newId,
          tenantId,
          oldRow.name,
          material.prefix,
          material.hash,
          sealAuthSecret(material.raw),
          JSON.stringify(scopes),
          expiresAt,
          actorUserId ?? null,
        ],
      );
      return { created: inserted.rows[0], prev: oldRow };
    });

    await Promise.all([
      this.audit.record({
        eventType: "service_token.revoked",
        tenantId,
        actorUserId: actorUserId ?? null,
        meta,
        detail: { id: prev.id, name: prev.name, prefix: prev.token_prefix, reason: "rotated" },
      }),
      this.audit.record({
        eventType: "service_token.created",
        tenantId,
        actorUserId: actorUserId ?? null,
        meta,
        detail: {
          id: created.id,
          name: created.name,
          prefix: created.token_prefix,
          scopes: normalizeStoredScopes(created.scopes),
          expires_at: toIso(created.expires_at),
          rotated_from_id: prev.id,
        },
      }),
    ]);

    return {
      id: created.id,
      name: created.name,
      token: material.raw,
      token_prefix: created.token_prefix,
      scopes: normalizeStoredScopes(created.scopes),
      expires_at: toIso(created.expires_at),
      created_at: toIso(created.created_at) ?? new Date().toISOString(),
      rotated_from_id: prev.id,
    };
  }

  async reveal(
    tenantId: string,
    id: string,
    actorUserId?: string,
    meta?: RequestMeta,
  ): Promise<RevealServiceTokenResponse> {
    const existing = await this.db.query<{
      id: string;
      name: string;
      token_prefix: string;
      token_ciphertext: string | null;
      expires_at: Date | string | null;
      revoked_at: Date | string | null;
    }>(
      `SELECT id, name, token_prefix, token_ciphertext, expires_at, revoked_at
       FROM service_tokens
       WHERE id = $1 AND tenant_id = $2`,
      [id, tenantId],
    );
    if (!existing.rowCount) {
      throw new NotFoundException({
        code: "TOKEN_NOT_FOUND",
        message: "服务令牌不存在或不属于当前工作空间",
      });
    }
    const row = existing.rows[0];
    if (row.revoked_at) {
      throw new BadRequestException({
        code: "TOKEN_REVOKED",
        message: "已吊销的服务令牌无法复制",
      });
    }
    const expiresAt = toIso(row.expires_at);
    if (expiresAt && Date.parse(expiresAt) <= Date.now()) {
      throw new BadRequestException({
        code: "TOKEN_EXPIRED",
        message: "已过期的服务令牌无法复制，请重新创建或轮换",
      });
    }
    if (!row.token_ciphertext) {
      throw new ConflictException({
        code: "TOKEN_SECRET_UNAVAILABLE",
        message: "该令牌未保存可复制的加密副本，请使用「轮换」生成新令牌",
      });
    }

    let rawToken: string;
    try {
      rawToken = unsealAuthSecret(row.token_ciphertext);
    } catch {
      throw new ConflictException({
        code: "TOKEN_DECRYPT_FAILED",
        message: "服务令牌加密副本无法解密（可能因加密密钥变更），请使用「轮换」重新生成",
      });
    }

    await this.audit.record({
      eventType: "service_token.revealed",
      tenantId,
      actorUserId: actorUserId ?? null,
      meta,
      detail: {
        id: row.id,
        name: row.name,
        prefix: row.token_prefix,
      },
    });

    return {
      id: row.id,
      name: row.name,
      token: rawToken,
      token_prefix: row.token_prefix,
      expires_at: expiresAt,
    };
  }

  async usage(tenantId: string, id: string) {
    const existing = await this.db.query<{ id: string }>(
      `SELECT id FROM service_tokens WHERE id = $1 AND tenant_id = $2`,
      [id, tenantId],
    );
    if (!existing.rowCount) {
      throw new NotFoundException({
        code: "TOKEN_NOT_FOUND",
        message: "服务令牌不存在或不属于当前工作空间",
      });
    }
    const stats = await this.db.query<{
      tool_name: string;
      status: string;
      call_count: number;
      avg_duration_ms: number;
      last_called_at: Date | string;
    }>(
      `SELECT tool_name,
              status,
              count(*)::int AS call_count,
              coalesce(round(avg(duration_ms))::int, 0) AS avg_duration_ms,
              max(created_at) AS last_called_at
       FROM mcp_call_logs
       WHERE token_id = $1
         AND tenant_id = $2
         AND created_at >= now() - interval '30 days'
       GROUP BY tool_name, status
       ORDER BY call_count DESC, tool_name ASC`,
      [id, tenantId],
    );
    const totalCalls = stats.rows.reduce((sum, row) => sum + Number(row.call_count ?? 0), 0);
    return {
      token_id: id,
      window_days: 30,
      total_calls: totalCalls,
      by_tool_status: stats.rows.map((row) => ({
        tool_name: row.tool_name,
        status: row.status,
        call_count: row.call_count,
        avg_duration_ms: row.avg_duration_ms,
        last_called_at: toIso(row.last_called_at),
      })),
    };
  }

  async authenticateBearerToken(rawToken: string): Promise<AuthenticateServiceTokenResult> {
    if (!TOKEN_FORMAT_RE.test(rawToken)) {
      return { ok: false, reason: "invalid_format" };
    }
    const hash = hashServiceToken(rawToken);
    const result = await this.db.query<AuthLookupRow>(
      `SELECT st.id, st.tenant_id, st.scopes, st.expires_at, st.revoked_at,
              t.disabled AS tenant_disabled
       FROM service_tokens st
       JOIN tenants t ON t.id = st.tenant_id
       WHERE st.token_hash = $1
       LIMIT 1`,
      [hash],
    );
    if (!result.rowCount) {
      return { ok: false, reason: "not_found" };
    }
    const row = result.rows[0];
    if (row.revoked_at) {
      return { ok: false, reason: "revoked", tokenId: row.id, tenantId: row.tenant_id };
    }
    if (row.expires_at) {
      const expiresMs = row.expires_at instanceof Date ? row.expires_at.getTime() : Date.parse(String(row.expires_at));
      if (Number.isFinite(expiresMs) && expiresMs <= Date.now()) {
        return { ok: false, reason: "expired", tokenId: row.id, tenantId: row.tenant_id };
      }
    }
    if (row.tenant_disabled) {
      return { ok: false, reason: "tenant_disabled", tokenId: row.id, tenantId: row.tenant_id };
    }

    this.touchLastUsedAsync(row.id);

    return {
      ok: true,
      tokenId: row.id,
      tenantId: row.tenant_id,
      scopes: normalizeStoredScopes(row.scopes),
    };
  }

  private touchLastUsedAsync(tokenId: string) {
    void this.db
      .query(
        `UPDATE service_tokens
         SET last_used_at = now()
         WHERE id = $1
           AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes')`,
        [tokenId],
      )
      .catch((error) => {
        this.logger.warn(`Failed to update service_tokens.last_used_at for ${tokenId}: ${String(error)}`);
      });
  }

  private validateName(input: unknown): string {
    if (typeof input !== "string") {
      throw new BadRequestException({ code: "INVALID_NAME", message: "请输入有效的令牌名称" });
    }
    const name = input.trim();
    if (!name || name.length > 64) {
      throw new BadRequestException({ code: "INVALID_NAME", message: "令牌名称长度需在 1 至 64 字符之间" });
    }
    return name;
  }

  private validateScopes(input: unknown): ServiceTokenScope[] {
    if (!Array.isArray(input) || input.length === 0) {
      throw new BadRequestException({ code: "INVALID_SCOPES", message: "请至少选择一个有效的令牌权限范围（scope）" });
    }
    const invalid = input.filter((item) => !isValidServiceTokenScope(item));
    if (invalid.length > 0) {
      throw new BadRequestException({
        code: "INVALID_SCOPES",
        message: `包含未知的 scope：${invalid.map(String).join(", ")}`,
      });
    }
    return Array.from(new Set(input as ServiceTokenScope[]));
  }

  private resolveRotatedExpiry(
    oldRow: Pick<ServiceTokenRow, "expires_at" | "created_at">,
  ): Date | null {
    const prevExpiresIso = toIso(oldRow.expires_at);
    if (!prevExpiresIso) {
      return null;
    }
    const prevExpiresMs = Date.parse(prevExpiresIso);
    const prevCreatedIso = toIso(oldRow.created_at);
    const prevCreatedMs = prevCreatedIso ? Date.parse(prevCreatedIso) : Number.NaN;
    const durationDays =
      Number.isFinite(prevExpiresMs) &&
      Number.isFinite(prevCreatedMs) &&
      prevExpiresMs > prevCreatedMs
        ? Math.min(
            MAX_TOKEN_EXPIRY_DAYS,
            Math.max(
              MIN_TOKEN_EXPIRY_DAYS,
              Math.round((prevExpiresMs - prevCreatedMs) / 86_400_000),
            ),
          )
        : FALLBACK_ROTATE_EXPIRY_DAYS;
    return new Date(Date.now() + durationDays * 86_400_000);
  }

  private validateExpiryDays(input: unknown): number | null {
    if (input === undefined || input === null) {
      return DEFAULT_TOKEN_EXPIRY_DAYS;
    }
    let normalized: unknown = input;
    if (typeof normalized === "string") {
      const trimmed = normalized.trim();
      if (!trimmed) {
        return DEFAULT_TOKEN_EXPIRY_DAYS;
      }
      normalized = trimmed;
    }
    if (typeof normalized !== "number" && typeof normalized !== "string") {
      throw new BadRequestException({
        code: "INVALID_EXPIRY",
        message: `令牌有效期须为不限时（留空或 0），或 ${MIN_TOKEN_EXPIRY_DAYS} 至 ${MAX_TOKEN_EXPIRY_DAYS} 之间的整数天`,
      });
    }
    const parsed = typeof normalized === "number" ? normalized : Number(normalized);
    if (parsed === 0) {
      return null;
    }
    if (!Number.isInteger(parsed) || parsed < MIN_TOKEN_EXPIRY_DAYS || parsed > MAX_TOKEN_EXPIRY_DAYS) {
      throw new BadRequestException({
        code: "INVALID_EXPIRY",
        message: `令牌有效期须为不限时（留空或 0），或 ${MIN_TOKEN_EXPIRY_DAYS} 至 ${MAX_TOKEN_EXPIRY_DAYS} 之间的整数天`,
      });
    }
    return parsed;
  }
}
