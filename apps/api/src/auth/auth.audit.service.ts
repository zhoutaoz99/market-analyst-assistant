import { Injectable, Logger } from "@nestjs/common";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import { RequestMeta } from "./auth.types";

const REDACTED_KEYS = new Set([
  "password",
  "passwordhash",
  "token",
  "accesstoken",
  "access_token",
  "idtoken",
  "id_token",
  "refreshtoken",
  "refresh_token",
  "code",
  "codeverifier",
  "code_verifier",
  "clientsecret",
  "client_secret",
  "secret",
  "authorization",
  "cookie",
]);

function sanitizeDetail(input: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!input) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    const lower = key.toLowerCase();
    if (REDACTED_KEYS.has(lower) || lower.includes("secret") || lower.includes("password") || lower.includes("token")) {
      continue;
    }
    if (typeof value === "string") {
      out[key] = value.slice(0, 300);
    } else if (typeof value === "number" || typeof value === "boolean" || value === null) {
      out[key] = value;
    } else if (Array.isArray(value)) {
      out[key] = value.slice(0, 20).map((item) => (typeof item === "string" ? item.slice(0, 100) : item));
    }
  }
  return out;
}

export interface AuditLogInput {
  eventType: string;
  tenantId?: string | null;
  userId?: string | null;
  employeeNo?: string | null;
  oidcSub?: string | null;
  actorUserId?: string | null;
  meta?: RequestMeta;
  detail?: Record<string, unknown>;
}

@Injectable()
export class AuthAuditService {
  private readonly logger = new Logger(AuthAuditService.name);

  constructor(private readonly db: PostgresService) {}

  async record(input: AuditLogInput): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO auth_audit_logs
         (id, event_type, tenant_id, user_id, employee_no, oidc_sub, actor_user_id, ip_address, user_agent, detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
        [
          createId("aud"),
          input.eventType,
          input.tenantId ?? null,
          input.userId ?? null,
          input.employeeNo ?? null,
          input.oidcSub ?? null,
          input.actorUserId ?? null,
          input.meta?.ipAddress ?? null,
          input.meta?.userAgent ?? null,
          JSON.stringify(sanitizeDetail(input.detail)),
        ],
      );
    } catch (error) {
      this.logger.warn(`Failed to write auth audit log (${input.eventType}): ${String(error)}`);
    }
  }

  async list(limit = 50, eventType?: string, tenantId?: string) {
    const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 200);
    const params: unknown[] = [];
    const conditions: string[] = [];
    if (eventType?.trim()) {
      params.push(eventType.trim());
      conditions.push(`l.event_type = $${params.length}`);
    }
    if (tenantId?.trim()) {
      params.push(tenantId.trim());
      conditions.push(`l.tenant_id = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    params.push(safeLimit);
    const result = await this.db.query<{
      id: string;
      event_type: string;
      tenant_id: string | null;
      user_id: string | null;
      employee_no: string | null;
      oidc_sub: string | null;
      actor_user_id: string | null;
      ip_address: string | null;
      user_agent: string | null;
      detail: Record<string, unknown>;
      created_at: Date | string;
      user_display_name: string | null;
      user_username: string | null;
      actor_display_name: string | null;
    }>(
      `SELECT l.id, l.event_type, l.tenant_id, l.user_id, l.employee_no, l.oidc_sub, l.actor_user_id,
              l.ip_address, l.user_agent, l.detail, l.created_at,
              u.display_name AS user_display_name, u.username AS user_username,
              a.display_name AS actor_display_name
       FROM auth_audit_logs l
       LEFT JOIN users u ON u.id = l.user_id
       LEFT JOIN users a ON a.id = l.actor_user_id
       ${where}
       ORDER BY l.created_at DESC
       LIMIT $${params.length}`,
      params,
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id,
        eventType: row.event_type,
        tenantId: row.tenant_id ?? null,
        userId: row.user_id,
        userDisplayName: row.user_display_name,
        userUsername: row.user_username,
        employeeNo: row.employee_no,
        oidcSub: row.oidc_sub,
        actorUserId: row.actor_user_id,
        actorDisplayName: row.actor_display_name,
        ipAddress: row.ip_address,
        detail: row.detail ?? {},
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      })),
    };
  }
}
