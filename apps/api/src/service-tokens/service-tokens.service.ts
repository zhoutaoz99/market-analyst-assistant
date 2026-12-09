import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { AuthAuditService } from "../auth/auth.audit.service";
import { sealAuthSecret, unsealAuthSecret } from "../auth/auth.crypto";
import { RequestMeta } from "../auth/auth.types";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import type { TenantRole } from "../tenants/tenant.types";
import { TenantsService } from "../tenants/tenants.service";
import {
  AdminCreateServiceTokenDto,
  CreateServiceTokenDto,
  UpdateServiceTokenScopesDto,
} from "./service-tokens.dto";
import {
  AdminCreateServiceTokenResponse,
  AdminRevealServiceTokenResponse,
  AdminServiceTokensListResponse,
  AdminServiceTokenTargetsResponse,
  AdminServiceTokenUserTarget,
  AdminServiceTokenView,
  AdminServiceTokenWorkspaceSummary,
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

export interface ServiceTokenAuditExtra {
  userId?: string | null;
  employeeNo?: string | null;
  managedByAdmin?: boolean;
  tenantName?: string | null;
}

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
  created_by_display_name?: string | null;
  created_by_username?: string | null;
  created_by_is_admin?: boolean | null;
  created_at: Date | string;
}

interface AdminServiceTokenRow extends ServiceTokenRow {
  tenant_name: string;
  tenant_type: "personal" | "team";
  tenant_disabled: boolean;
  owner_user_id: string;
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
}

interface AdminWorkspaceSummaryRow {
  id: string;
  name: string;
  type: "personal" | "team";
  disabled: boolean;
  owner_user_id: string;
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
  member_count: number;
  active_token_count: number;
  total_token_count: number;
}

interface AdminTokenTargetLookupRow {
  id: string;
  tenant_id: string;
  tenant_name: string;
  tenant_type: "personal" | "team";
  tenant_disabled: boolean;
  owner_user_id: string;
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
  owner_disabled: boolean | null;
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
    created_by_display_name: row.created_by_display_name ?? null,
    created_by_username: row.created_by_username ?? null,
    created_by_is_admin: Boolean(row.created_by_is_admin),
    created_at: toIso(row.created_at) ?? new Date().toISOString(),
  };
}

function toAdminTokenView(row: AdminServiceTokenRow): AdminServiceTokenView {
  return {
    ...toPublicView(row),
    tenant_name: row.tenant_name,
    tenant_type: row.tenant_type === "personal" ? "personal" : "team",
    tenant_disabled: Boolean(row.tenant_disabled),
    owner_user_id: row.owner_user_id,
    owner_display_name: row.owner_display_name ?? null,
    owner_username: row.owner_username ?? null,
    owner_employee_no: row.owner_employee_no ?? null,
  };
}

function toWorkspaceSummary(row: AdminWorkspaceSummaryRow): AdminServiceTokenWorkspaceSummary {
  return {
    id: row.id,
    name: row.name,
    type: row.type === "personal" ? "personal" : "team",
    disabled: Boolean(row.disabled),
    owner_user_id: row.owner_user_id,
    owner_display_name: row.owner_display_name ?? null,
    owner_username: row.owner_username ?? null,
    owner_employee_no: row.owner_employee_no ?? null,
    member_count: Number(row.member_count ?? 0),
    active_token_count: Number(row.active_token_count ?? 0),
    total_token_count: Number(row.total_token_count ?? 0),
  };
}

@Injectable()
export class ServiceTokensService {
  private readonly logger = new Logger(ServiceTokensService.name);

  constructor(
    private readonly db: PostgresService,
    private readonly audit: AuthAuditService,
    @Optional() private readonly tenants?: TenantsService,
  ) {}

  async list(tenantId: string): Promise<{ items: ServiceTokenPublicView[] }> {
    const result = await this.db.query<ServiceTokenRow>(
      `SELECT st.id, st.tenant_id, st.name, st.token_prefix,
              (st.token_ciphertext IS NOT NULL) AS has_ciphertext,
              st.scopes, st.expires_at, st.last_used_at,
              st.revoked_at, st.created_by_user_id, st.created_at,
              u.display_name AS created_by_display_name,
              u.username AS created_by_username,
              (u.role = 'admin' OR u.is_platform_admin) AS created_by_is_admin
       FROM service_tokens st
       LEFT JOIN users u ON u.id = st.created_by_user_id
       WHERE st.tenant_id = $1
       ORDER BY st.created_at DESC`,
      [tenantId],
    );
    return { items: result.rows.map(toPublicView) };
  }

  async create(
    tenantId: string,
    dto: CreateServiceTokenDto,
    actorUserId?: string,
    meta?: RequestMeta,
    auditExtra?: ServiceTokenAuditExtra,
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
      userId: auditExtra?.userId ?? null,
      employeeNo: auditExtra?.employeeNo ?? null,
      actorUserId: actorUserId ?? null,
      meta,
      detail: {
        id: row.id,
        name,
        prefix: material.prefix,
        scopes,
        expires_at: toIso(row.expires_at),
        ...(auditExtra?.managedByAdmin ? { managed_by_admin: true } : {}),
        ...(auditExtra?.tenantName ? { tenant_name: auditExtra.tenantName } : {}),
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
    auditExtra?: ServiceTokenAuditExtra,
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
      userId: auditExtra?.userId ?? null,
      employeeNo: auditExtra?.employeeNo ?? null,
      actorUserId: actorUserId ?? null,
      meta,
      detail: {
        id,
        name: prev.name,
        prefix: prev.token_prefix,
        reason,
        hard_deleted: true,
        ...(auditExtra?.managedByAdmin ? { managed_by_admin: true } : {}),
        ...(auditExtra?.tenantName ? { tenant_name: auditExtra.tenantName } : {}),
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

  async updateScopes(
    tenantId: string,
    id: string,
    dto: UpdateServiceTokenScopesDto,
    actorUserId?: string,
    meta?: RequestMeta,
    auditExtra?: ServiceTokenAuditExtra,
  ): Promise<ServiceTokenPublicView> {
    const scopes = this.validateScopes(dto.scopes);

    const { updatedRow, previousScopes } = await this.db.transaction(async (client) => {
      const existing = await client.query<ServiceTokenRow>(
        `SELECT st.id, st.tenant_id, st.name, st.token_prefix,
                (st.token_ciphertext IS NOT NULL) AS has_ciphertext,
                st.scopes, st.expires_at, st.last_used_at, st.revoked_at,
                st.created_by_user_id, st.created_at
         FROM service_tokens st
         WHERE st.id = $1 AND st.tenant_id = $2
         FOR UPDATE`,
        [id, tenantId],
      );
      if (!existing.rowCount) {
        throw new NotFoundException({
          code: "TOKEN_NOT_FOUND",
          message: "服务令牌不存在或不属于当前工作空间",
        });
      }
      const prev = existing.rows[0];
      const expiresAtIso = toIso(prev.expires_at);
      if (prev.revoked_at || (expiresAtIso && Date.parse(expiresAtIso) <= Date.now())) {
        throw new BadRequestException({
          code: "TOKEN_INACTIVE",
          message: "仅支持修改有效状态的服务令牌权限范围",
        });
      }

      const prevScopes = normalizeStoredScopes(prev.scopes);
      const updated = await client.query<ServiceTokenRow>(
        `UPDATE service_tokens
         SET scopes = $1::jsonb
         WHERE id = $2 AND tenant_id = $3
         RETURNING id, tenant_id, name, token_prefix,
                   (token_ciphertext IS NOT NULL) AS has_ciphertext,
                   scopes, expires_at, last_used_at, revoked_at,
                   created_by_user_id, created_at`,
        [JSON.stringify(scopes), id, tenantId],
      );
      return {
        updatedRow: updated.rows[0],
        previousScopes: prevScopes,
      };
    });

    await this.audit.record({
      eventType: "service_token.scopes_updated",
      tenantId,
      userId: auditExtra?.userId ?? null,
      employeeNo: auditExtra?.employeeNo ?? null,
      actorUserId: actorUserId ?? null,
      meta,
      detail: {
        id: updatedRow.id,
        name: updatedRow.name,
        prefix: updatedRow.token_prefix,
        previous_scopes: previousScopes,
        scopes,
        ...(auditExtra?.managedByAdmin ? { managed_by_admin: true } : {}),
        ...(auditExtra?.tenantName ? { tenant_name: auditExtra.tenantName } : {}),
      },
    });

    return toPublicView(updatedRow);
  }

  async rotate(
    tenantId: string,
    id: string,
    actorUserId?: string,
    meta?: RequestMeta,
    auditExtra?: ServiceTokenAuditExtra,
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
        userId: auditExtra?.userId ?? null,
        employeeNo: auditExtra?.employeeNo ?? null,
        actorUserId: actorUserId ?? null,
        meta,
        detail: {
          id: prev.id,
          name: prev.name,
          prefix: prev.token_prefix,
          reason: auditExtra?.managedByAdmin ? "admin_rotated" : "rotated",
          ...(auditExtra?.managedByAdmin ? { managed_by_admin: true } : {}),
          ...(auditExtra?.tenantName ? { tenant_name: auditExtra.tenantName } : {}),
        },
      }),
      this.audit.record({
        eventType: "service_token.created",
        tenantId,
        userId: auditExtra?.userId ?? null,
        employeeNo: auditExtra?.employeeNo ?? null,
        actorUserId: actorUserId ?? null,
        meta,
        detail: {
          id: created.id,
          name: created.name,
          prefix: created.token_prefix,
          scopes: normalizeStoredScopes(created.scopes),
          expires_at: toIso(created.expires_at),
          rotated_from_id: prev.id,
          ...(auditExtra?.managedByAdmin ? { managed_by_admin: true } : {}),
          ...(auditExtra?.tenantName ? { tenant_name: auditExtra.tenantName } : {}),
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
    auditExtra?: ServiceTokenAuditExtra,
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
      userId: auditExtra?.userId ?? null,
      employeeNo: auditExtra?.employeeNo ?? null,
      actorUserId: actorUserId ?? null,
      meta,
      detail: {
        id: row.id,
        name: row.name,
        prefix: row.token_prefix,
        ...(auditExtra?.managedByAdmin ? { managed_by_admin: true } : {}),
        ...(auditExtra?.tenantName ? { tenant_name: auditExtra.tenantName } : {}),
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

  // ==================== PLATFORM ADMIN CROSS-TENANT MANAGEMENT ====================

  async listAdminTargets(search?: string): Promise<AdminServiceTokenTargetsResponse> {
    const [usersRes, tenantsRes, membershipsRes] = await Promise.all([
      this.db.query<{
        id: string;
        username: string;
        display_name: string;
        employee_no: string | null;
        department: string | null;
        email: string | null;
        role: "admin" | "user";
        is_platform_admin: boolean;
        disabled: boolean;
      }>(
        `SELECT id, username, display_name, employee_no, department, email, role, is_platform_admin, disabled
         FROM users
         ORDER BY disabled ASC,
                  CASE WHEN role = 'admin' OR is_platform_admin THEN 0 ELSE 1 END,
                  created_at ASC`,
      ),
      this.db.query<AdminWorkspaceSummaryRow>(
        `SELECT t.id, t.name, t.type, t.disabled, t.owner_user_id,
                owner_u.display_name AS owner_display_name,
                owner_u.username AS owner_username,
                owner_u.employee_no AS owner_employee_no,
                (SELECT count(*)::int FROM tenant_members tm
                 WHERE tm.tenant_id = t.id AND tm.status = 'active') AS member_count,
                (SELECT count(*)::int FROM service_tokens st
                 WHERE st.tenant_id = t.id
                   AND st.revoked_at IS NULL
                   AND (st.expires_at IS NULL OR st.expires_at > now())) AS active_token_count,
                (SELECT count(*)::int FROM service_tokens st
                 WHERE st.tenant_id = t.id) AS total_token_count
         FROM tenants t
         LEFT JOIN users owner_u ON owner_u.id = t.owner_user_id
         ORDER BY t.disabled ASC,
                  CASE WHEN t.type = 'team' THEN 0 ELSE 1 END,
                  t.created_at ASC`,
      ),
      this.db.query<{
        user_id: string;
        tenant_id: string;
        role: TenantRole;
      }>(
        `SELECT tm.user_id, tm.tenant_id, tm.role
         FROM tenant_members tm
         JOIN tenants t ON t.id = tm.tenant_id
         WHERE tm.status = 'active' AND t.type = 'team'
         ORDER BY tm.joined_at ASC`,
      ),
    ]);

    const workspaceById = new Map<string, AdminServiceTokenWorkspaceSummary>();
    const personalByOwner = new Map<string, AdminServiceTokenWorkspaceSummary>();
    const allTeamTenants: AdminServiceTokenWorkspaceSummary[] = [];

    for (const row of tenantsRes.rows) {
      const summary = toWorkspaceSummary(row);
      workspaceById.set(summary.id, summary);
      if (summary.type === "personal") {
        if (!personalByOwner.has(summary.owner_user_id)) {
          personalByOwner.set(summary.owner_user_id, summary);
        }
      } else {
        allTeamTenants.push(summary);
      }
    }

    const userTeamMap = new Map<string, AdminServiceTokenUserTarget["team_tenants"]>();
    for (const m of membershipsRes.rows) {
      const ws = workspaceById.get(m.tenant_id);
      if (!ws || ws.type !== "team") continue;
      const list = userTeamMap.get(m.user_id) ?? [];
      list.push({
        id: ws.id,
        name: ws.name,
        role: m.role,
        disabled: ws.disabled,
        active_token_count: ws.active_token_count,
        total_token_count: ws.total_token_count,
      });
      userTeamMap.set(m.user_id, list);
    }

    const allUsers: AdminServiceTokenUserTarget[] = usersRes.rows.map((u) => ({
      id: u.id,
      username: u.username,
      display_name: u.display_name,
      employee_no: u.employee_no ?? null,
      department: u.department ?? null,
      email: u.email ?? null,
      role: u.is_platform_admin || u.role === "admin" ? "admin" : "user",
      disabled: Boolean(u.disabled),
      personal_tenant: personalByOwner.get(u.id) ?? null,
      team_tenants: userTeamMap.get(u.id) ?? [],
    }));

    const totalActiveTokens = Array.from(workspaceById.values()).reduce(
      (sum, ws) => sum + ws.active_token_count,
      0,
    );
    const configuredUsers = allUsers.filter(
      (u) => (u.personal_tenant?.active_token_count ?? 0) > 0,
    ).length;
    const configuredTeamTenants = allTeamTenants.filter((t) => t.active_token_count > 0).length;

    const query = search?.trim().toLowerCase() ?? "";
    const filteredUsers = query
      ? allUsers.filter((u) =>
          [
            u.display_name,
            u.username,
            u.employee_no ?? "",
            u.department ?? "",
            u.email ?? "",
            u.personal_tenant?.name ?? "",
          ]
            .join(" ")
            .toLowerCase()
            .includes(query),
        )
      : allUsers;

    const filteredTeamTenants = query
      ? allTeamTenants.filter((t) =>
          [
            t.name,
            t.owner_display_name ?? "",
            t.owner_username ?? "",
            t.owner_employee_no ?? "",
          ]
            .join(" ")
            .toLowerCase()
            .includes(query),
        )
      : allTeamTenants;

    return {
      users: filteredUsers,
      team_tenants: filteredTeamTenants,
      stats: {
        total_active_tokens: totalActiveTokens,
        configured_users: configuredUsers,
        total_users: allUsers.length,
        configured_team_tenants: configuredTeamTenants,
        total_team_tenants: allTeamTenants.length,
      },
    };
  }

  async listForAdmin(params: {
    tenantId?: string;
    userId?: string;
    search?: string;
  }): Promise<AdminServiceTokensListResponse> {
    const tenantId = params.tenantId?.trim() || "";
    const userId = params.userId?.trim() || "";
    const search = params.search?.trim() || "";

    if (tenantId) {
      const targetTenant = await this.getAdminWorkspaceSummary(tenantId);
      if (!targetTenant) {
        throw new NotFoundException({
          code: "TENANT_NOT_FOUND",
          message: "目标工作空间不存在",
        });
      }
      const targetUser = userId
        ? await this.getAdminUserTarget(userId)
        : targetTenant.type === "personal"
          ? await this.getAdminUserTarget(targetTenant.owner_user_id)
          : null;
      const items = await this.queryAdminTokenRows("WHERE st.tenant_id = $1", [tenantId]);
      return {
        items,
        target_tenant: targetTenant,
        target_user: targetUser,
        personal_tenant_initialized: true,
      };
    }

    if (userId) {
      const targetUser = await this.getAdminUserTarget(userId);
      if (!targetUser) {
        throw new NotFoundException({
          code: "USER_NOT_FOUND",
          message: "目标用户不存在",
        });
      }
      if (!targetUser.personal_tenant) {
        return {
          items: [],
          target_tenant: null,
          target_user: targetUser,
          personal_tenant_initialized: false,
        };
      }
      const items = await this.queryAdminTokenRows("WHERE st.tenant_id = $1", [
        targetUser.personal_tenant.id,
      ]);
      return {
        items,
        target_tenant: targetUser.personal_tenant,
        target_user: targetUser,
        personal_tenant_initialized: true,
      };
    }

    if (search) {
      const pattern = `%${search}%`;
      const items = await this.queryAdminTokenRows(
        `WHERE (
           st.name ILIKE $1
           OR st.token_prefix ILIKE $1
           OR t.name ILIKE $1
           OR COALESCE(owner_u.display_name, '') ILIKE $1
           OR COALESCE(owner_u.username, '') ILIKE $1
           OR COALESCE(owner_u.employee_no, '') ILIKE $1
         )`,
        [pattern],
      );
      return { items, target_tenant: null, target_user: null };
    }

    const items = await this.queryAdminTokenRows("", []);
    return { items, target_tenant: null, target_user: null };
  }

  async createForAdmin(
    dto: AdminCreateServiceTokenDto,
    actorUserId: string,
    meta?: RequestMeta,
  ): Promise<AdminCreateServiceTokenResponse> {
    const requestedTenantId = dto.tenantId?.trim() || "";
    const requestedUserId = dto.userId?.trim() || "";

    if (!requestedTenantId && !requestedUserId) {
      throw new BadRequestException({
        code: "TARGET_REQUIRED",
        message: "请指定要配置服务令牌的目标用户或工作空间",
      });
    }

    let resolvedTenantId: string;
    let resolvedTenantName: string;
    let resolvedTenantType: "personal" | "team";
    let ownerUserId: string | null = null;
    let ownerDisplayName: string | null = null;
    let ownerUsername: string | null = null;
    let ownerEmployeeNo: string | null = null;
    let personalTenantCreated = false;

    if (requestedTenantId) {
      const tenantRes = await this.db.query<{
        id: string;
        name: string;
        type: "personal" | "team";
        disabled: boolean;
        owner_user_id: string;
        owner_display_name: string | null;
        owner_username: string | null;
        owner_employee_no: string | null;
        owner_disabled: boolean | null;
      }>(
        `SELECT t.id, t.name, t.type, t.disabled, t.owner_user_id,
                u.display_name AS owner_display_name,
                u.username AS owner_username,
                u.employee_no AS owner_employee_no,
                u.disabled AS owner_disabled
         FROM tenants t
         LEFT JOIN users u ON u.id = t.owner_user_id
         WHERE t.id = $1`,
        [requestedTenantId],
      );
      if (!tenantRes.rowCount) {
        throw new NotFoundException({
          code: "TENANT_NOT_FOUND",
          message: "目标工作空间不存在",
        });
      }
      const row = tenantRes.rows[0];
      if (row.disabled) {
        throw new BadRequestException({
          code: "TENANT_DISABLED",
          message: "目标工作空间已停用，无法创建服务令牌",
        });
      }
      if (row.type === "personal" && row.owner_disabled) {
        throw new BadRequestException({
          code: "USER_DISABLED",
          message: "该用户账号已停用，无法为其个人空间创建新服务令牌",
        });
      }
      resolvedTenantId = row.id;
      resolvedTenantName = row.name;
      resolvedTenantType = row.type === "personal" ? "personal" : "team";
      ownerUserId = row.owner_user_id;
      ownerDisplayName = row.owner_display_name ?? null;
      ownerUsername = row.owner_username ?? null;
      ownerEmployeeNo = row.owner_employee_no ?? null;
    } else {
      if (!this.tenants) {
        throw new BadRequestException({
          code: "TENANTS_SERVICE_UNAVAILABLE",
          message: "工作空间服务不可用，无法初始化用户个人工作空间",
        });
      }
      const ensured = await this.tenants.ensurePersonalTenantForUser(requestedUserId);
      if (ensured.disabled) {
        throw new BadRequestException({
          code: "TENANT_DISABLED",
          message: "该用户的个人工作空间已停用，无法创建服务令牌",
        });
      }
      if (ensured.user.disabled) {
        throw new BadRequestException({
          code: "USER_DISABLED",
          message: "该用户账号已停用，无法为其个人空间创建新服务令牌",
        });
      }
      resolvedTenantId = ensured.id;
      resolvedTenantName = ensured.name;
      resolvedTenantType = "personal";
      ownerUserId = ensured.user.id;
      ownerDisplayName = ensured.user.displayName;
      ownerUsername = ensured.user.username;
      ownerEmployeeNo = ensured.user.employeeNo;
      personalTenantCreated = ensured.created;
    }

    const created = await this.create(resolvedTenantId, dto, actorUserId, meta, {
      userId: ownerUserId,
      employeeNo: ownerEmployeeNo,
      managedByAdmin: true,
      tenantName: resolvedTenantName,
    });

    return {
      ...created,
      tenant_id: resolvedTenantId,
      tenant_name: resolvedTenantName,
      tenant_type: resolvedTenantType,
      owner_display_name: ownerDisplayName,
      owner_username: ownerUsername,
      owner_employee_no: ownerEmployeeNo,
      ...(personalTenantCreated ? { personal_tenant_created: true } : {}),
    };
  }

  async revealForAdmin(
    tokenId: string,
    actorUserId: string,
    meta?: RequestMeta,
  ): Promise<AdminRevealServiceTokenResponse> {
    const target = await this.lookupTokenAdminTarget(tokenId);
    const revealed = await this.reveal(target.tenant_id, tokenId, actorUserId, meta, {
      userId: target.owner_user_id,
      employeeNo: target.owner_employee_no,
      managedByAdmin: true,
      tenantName: target.tenant_name,
    });
    return {
      ...revealed,
      tenant_id: target.tenant_id,
      tenant_name: target.tenant_name,
      tenant_type: target.tenant_type === "personal" ? "personal" : "team",
      owner_display_name: target.owner_display_name ?? null,
      owner_username: target.owner_username ?? null,
      owner_employee_no: target.owner_employee_no ?? null,
    };
  }

  async rotateForAdmin(
    tokenId: string,
    actorUserId: string,
    meta?: RequestMeta,
  ): Promise<AdminCreateServiceTokenResponse> {
    const target = await this.lookupTokenAdminTarget(tokenId);
    if (target.tenant_disabled) {
      throw new BadRequestException({
        code: "TENANT_DISABLED",
        message: "目标工作空间已停用，无法轮换服务令牌",
      });
    }
    if (target.tenant_type === "personal" && target.owner_disabled) {
      throw new BadRequestException({
        code: "USER_DISABLED",
        message: "该用户账号已停用，无法轮换其个人空间的服务令牌",
      });
    }
    const rotated = await this.rotate(target.tenant_id, tokenId, actorUserId, meta, {
      userId: target.owner_user_id,
      employeeNo: target.owner_employee_no,
      managedByAdmin: true,
      tenantName: target.tenant_name,
    });
    return {
      ...rotated,
      tenant_id: target.tenant_id,
      tenant_name: target.tenant_name,
      tenant_type: target.tenant_type === "personal" ? "personal" : "team",
      owner_display_name: target.owner_display_name ?? null,
      owner_username: target.owner_username ?? null,
      owner_employee_no: target.owner_employee_no ?? null,
    };
  }

  async updateScopesForAdmin(
    tokenId: string,
    dto: UpdateServiceTokenScopesDto,
    actorUserId: string,
    meta?: RequestMeta,
  ): Promise<AdminServiceTokenView> {
    const target = await this.lookupTokenAdminTarget(tokenId);
    if (target.tenant_disabled) {
      throw new BadRequestException({
        code: "TENANT_DISABLED",
        message: "目标工作空间已停用，无法修改服务令牌权限范围",
      });
    }
    if (target.tenant_type === "personal" && target.owner_disabled) {
      throw new BadRequestException({
        code: "USER_DISABLED",
        message: "该用户账号已停用，无法修改其个人空间的服务令牌权限范围",
      });
    }
    const updated = await this.updateScopes(target.tenant_id, tokenId, dto, actorUserId, meta, {
      userId: target.owner_user_id,
      employeeNo: target.owner_employee_no,
      managedByAdmin: true,
      tenantName: target.tenant_name,
    });
    return {
      ...updated,
      tenant_name: target.tenant_name,
      tenant_type: target.tenant_type === "personal" ? "personal" : "team",
      tenant_disabled: Boolean(target.tenant_disabled),
      owner_user_id: target.owner_user_id,
      owner_display_name: target.owner_display_name ?? null,
      owner_username: target.owner_username ?? null,
      owner_employee_no: target.owner_employee_no ?? null,
    };
  }

  async revokeForAdmin(
    tokenId: string,
    actorUserId: string,
    meta?: RequestMeta,
  ) {
    const target = await this.lookupTokenAdminTarget(tokenId);
    return this.revoke(target.tenant_id, tokenId, actorUserId, meta, "admin_manual", {
      userId: target.owner_user_id,
      employeeNo: target.owner_employee_no,
      managedByAdmin: true,
      tenantName: target.tenant_name,
    });
  }

  async usageForAdmin(tokenId: string) {
    const target = await this.lookupTokenAdminTarget(tokenId);
    return this.usage(target.tenant_id, tokenId);
  }

  private async lookupTokenAdminTarget(tokenId: string): Promise<AdminTokenTargetLookupRow> {
    const res = await this.db.query<AdminTokenTargetLookupRow>(
      `SELECT st.id, st.tenant_id,
              t.name AS tenant_name, t.type AS tenant_type, t.disabled AS tenant_disabled,
              t.owner_user_id,
              owner_u.display_name AS owner_display_name,
              owner_u.username AS owner_username,
              owner_u.employee_no AS owner_employee_no,
              owner_u.disabled AS owner_disabled
       FROM service_tokens st
       JOIN tenants t ON t.id = st.tenant_id
       LEFT JOIN users owner_u ON owner_u.id = t.owner_user_id
       WHERE st.id = $1`,
      [tokenId],
    );
    if (!res.rowCount) {
      throw new NotFoundException({
        code: "TOKEN_NOT_FOUND",
        message: "服务令牌不存在",
      });
    }
    return res.rows[0];
  }

  private async getAdminWorkspaceSummary(
    tenantId: string,
  ): Promise<AdminServiceTokenWorkspaceSummary | null> {
    const res = await this.db.query<AdminWorkspaceSummaryRow>(
      `SELECT t.id, t.name, t.type, t.disabled, t.owner_user_id,
              owner_u.display_name AS owner_display_name,
              owner_u.username AS owner_username,
              owner_u.employee_no AS owner_employee_no,
              (SELECT count(*)::int FROM tenant_members tm
               WHERE tm.tenant_id = t.id AND tm.status = 'active') AS member_count,
              (SELECT count(*)::int FROM service_tokens st
               WHERE st.tenant_id = t.id
                 AND st.revoked_at IS NULL
                 AND (st.expires_at IS NULL OR st.expires_at > now())) AS active_token_count,
              (SELECT count(*)::int FROM service_tokens st
               WHERE st.tenant_id = t.id) AS total_token_count
       FROM tenants t
       LEFT JOIN users owner_u ON owner_u.id = t.owner_user_id
       WHERE t.id = $1
       LIMIT 1`,
      [tenantId],
    );
    if (!res.rowCount) return null;
    return toWorkspaceSummary(res.rows[0]);
  }

  private async getAdminUserTarget(userId: string): Promise<AdminServiceTokenUserTarget | null> {
    const userRes = await this.db.query<{
      id: string;
      username: string;
      display_name: string;
      employee_no: string | null;
      department: string | null;
      email: string | null;
      role: "admin" | "user";
      is_platform_admin: boolean;
      disabled: boolean;
    }>(
      `SELECT id, username, display_name, employee_no, department, email, role, is_platform_admin, disabled
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [userId],
    );
    if (!userRes.rowCount) return null;
    const u = userRes.rows[0];

    const [personalRes, teamsRes] = await Promise.all([
      this.db.query<AdminWorkspaceSummaryRow>(
        `SELECT t.id, t.name, t.type, t.disabled, t.owner_user_id,
                owner_u.display_name AS owner_display_name,
                owner_u.username AS owner_username,
                owner_u.employee_no AS owner_employee_no,
                (SELECT count(*)::int FROM tenant_members tm
                 WHERE tm.tenant_id = t.id AND tm.status = 'active') AS member_count,
                (SELECT count(*)::int FROM service_tokens st
                 WHERE st.tenant_id = t.id
                   AND st.revoked_at IS NULL
                   AND (st.expires_at IS NULL OR st.expires_at > now())) AS active_token_count,
                (SELECT count(*)::int FROM service_tokens st
                 WHERE st.tenant_id = t.id) AS total_token_count
         FROM tenants t
         LEFT JOIN users owner_u ON owner_u.id = t.owner_user_id
         WHERE t.owner_user_id = $1 AND t.type = 'personal'
         ORDER BY t.created_at ASC
         LIMIT 1`,
        [userId],
      ),
      this.db.query<{
        id: string;
        name: string;
        role: TenantRole;
        disabled: boolean;
        active_token_count: number;
        total_token_count: number;
      }>(
        `SELECT t.id, t.name, tm.role, t.disabled,
                (SELECT count(*)::int FROM service_tokens st
                 WHERE st.tenant_id = t.id
                   AND st.revoked_at IS NULL
                   AND (st.expires_at IS NULL OR st.expires_at > now())) AS active_token_count,
                (SELECT count(*)::int FROM service_tokens st
                 WHERE st.tenant_id = t.id) AS total_token_count
         FROM tenant_members tm
         JOIN tenants t ON t.id = tm.tenant_id
         WHERE tm.user_id = $1 AND tm.status = 'active' AND t.type = 'team'
         ORDER BY tm.joined_at ASC`,
        [userId],
      ),
    ]);

    return {
      id: u.id,
      username: u.username,
      display_name: u.display_name,
      employee_no: u.employee_no ?? null,
      department: u.department ?? null,
      email: u.email ?? null,
      role: u.is_platform_admin || u.role === "admin" ? "admin" : "user",
      disabled: Boolean(u.disabled),
      personal_tenant: personalRes.rowCount ? toWorkspaceSummary(personalRes.rows[0]) : null,
      team_tenants: teamsRes.rows.map((row) => ({
        id: row.id,
        name: row.name,
        role: row.role,
        disabled: Boolean(row.disabled),
        active_token_count: Number(row.active_token_count ?? 0),
        total_token_count: Number(row.total_token_count ?? 0),
      })),
    };
  }

  private async queryAdminTokenRows(
    whereClause: string,
    params: unknown[],
  ): Promise<AdminServiceTokenView[]> {
    const result = await this.db.query<AdminServiceTokenRow>(
      `SELECT st.id, st.tenant_id, st.name, st.token_prefix,
              (st.token_ciphertext IS NOT NULL) AS has_ciphertext,
              st.scopes, st.expires_at, st.last_used_at,
              st.revoked_at, st.created_by_user_id, st.created_at,
              creator.display_name AS created_by_display_name,
              creator.username AS created_by_username,
              (creator.role = 'admin' OR creator.is_platform_admin) AS created_by_is_admin,
              t.name AS tenant_name,
              t.type AS tenant_type,
              t.disabled AS tenant_disabled,
              t.owner_user_id,
              owner_u.display_name AS owner_display_name,
              owner_u.username AS owner_username,
              owner_u.employee_no AS owner_employee_no
       FROM service_tokens st
       JOIN tenants t ON t.id = st.tenant_id
       LEFT JOIN users owner_u ON owner_u.id = t.owner_user_id
       LEFT JOIN users creator ON creator.id = st.created_by_user_id
       ${whereClause}
       ORDER BY st.created_at DESC
       LIMIT 500`,
      params,
    );
    return result.rows.map(toAdminTokenView);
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
