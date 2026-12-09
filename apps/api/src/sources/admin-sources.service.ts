import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";
import { ListDocumentsDto } from "../documents/documents.dto";
import { DocumentsService } from "../documents/documents.service";
import type { TenantRole } from "../tenants/tenant.types";
import {
  AdminSourceGroupItem,
  AdminSourceItem,
  AdminSourcesListResponse,
  AdminSourceTargetsResponse,
  AdminSourceUserTarget,
  AdminSourceWorkspaceSummary,
} from "./admin-sources.types";
import { AdminListSourceDocumentsDto } from "./sources.dto";
import { MCP_SYNC_ACTIVE_WINDOW_MINUTES } from "./sources.service";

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
  source_count: number;
  enabled_source_count: number;
  mp2rss_source_count: number;
  mcp_source_count: number;
  alert_source_count: number;
  document_count: number;
}

interface AdminSourceRow {
  tenant_source_id: string;
  tenant_id: string;
  tenant_name: string;
  tenant_type: "personal" | "team";
  tenant_disabled: boolean;
  owner_user_id: string;
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
  created_by_user_id: string | null;
  created_by_display_name: string | null;
  created_by_username: string | null;
  id: string;
  group_id: string | null;
  platform: string;
  name: string;
  canonical_key: string | null;
  enabled: boolean;
  priority: number;
  poll_interval_sec: number;
  next_poll_at: Date | string | null;
  last_document_at: Date | string | null;
  created_at: Date | string | null;
  updated_at: Date | string | null;
  group_name: string | null;
  group_color: string | null;
  binding_id: string | null;
  provider: string | null;
  provider_source_id: string | null;
  avatar_url: string | null;
  site_url: string | null;
  site_name: string | null;
  profile_status: string | null;
  skill: string | null;
  skill_version: string | null;
  skill_origin: string | null;
  provider_config: Record<string, unknown> | null;
  provider_status: string;
  last_success_at: Date | string | null;
  last_sync_created: number | null;
  last_error_at: Date | string | null;
  last_error: string | null;
  document_count: number;
}

const MCP_SYNCING_EXPR = `(
  b.provider = 'mcp'
  AND ts.enabled
  AND s.enabled
  AND b.sync_active_at IS NOT NULL
  AND b.sync_active_at > now() - interval '${MCP_SYNC_ACTIVE_WINDOW_MINUTES} minutes'
)`;

const PROVIDER_STATUS_EXPR = `CASE
  WHEN ${MCP_SYNCING_EXPR} THEN 'syncing'
  ELSE COALESCE(b.status, 'manual')
END`;

const ALERT_STATUS_EXPR = `(
  ts.enabled
  AND b.status IN ('degraded', 'auth_required', 'rate_limited')
  AND NOT ${MCP_SYNCING_EXPR}
)`;

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function toWorkspaceSummary(row: AdminWorkspaceSummaryRow): AdminSourceWorkspaceSummary {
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
    source_count: Number(row.source_count ?? 0),
    enabled_source_count: Number(row.enabled_source_count ?? 0),
    mp2rss_source_count: Number(row.mp2rss_source_count ?? 0),
    mcp_source_count: Number(row.mcp_source_count ?? 0),
    alert_source_count: Number(row.alert_source_count ?? 0),
    document_count: Number(row.document_count ?? 0),
  };
}

function toAdminSourceItem(row: AdminSourceRow): AdminSourceItem {
  return {
    tenant_source_id: row.tenant_source_id,
    tenant_id: row.tenant_id,
    tenant_name: row.tenant_name,
    tenant_type: row.tenant_type === "personal" ? "personal" : "team",
    tenant_disabled: Boolean(row.tenant_disabled),
    owner_user_id: row.owner_user_id,
    owner_display_name: row.owner_display_name ?? null,
    owner_username: row.owner_username ?? null,
    owner_employee_no: row.owner_employee_no ?? null,
    created_by_user_id: row.created_by_user_id ?? null,
    created_by_display_name: row.created_by_display_name ?? null,
    created_by_username: row.created_by_username ?? null,
    id: row.id,
    group_id: row.group_id ?? null,
    platform: row.platform,
    name: row.name,
    canonical_key: row.canonical_key ?? null,
    enabled: Boolean(row.enabled),
    priority: Number(row.priority ?? 100),
    poll_interval_sec: Number(row.poll_interval_sec ?? 1800),
    next_poll_at: toIso(row.next_poll_at),
    last_document_at: toIso(row.last_document_at),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
    group_name: row.group_name ?? null,
    group_color: row.group_color ?? null,
    binding_id: row.binding_id ?? null,
    provider: row.provider ?? null,
    provider_source_id: row.provider_source_id ?? null,
    avatar_url: row.avatar_url ?? null,
    site_url: row.site_url ?? null,
    site_name: row.site_name ?? null,
    profile_status: row.profile_status ?? null,
    skill: row.skill ?? null,
    skill_version: row.skill_version ?? null,
    skill_origin: row.skill_origin ?? null,
    provider_config: row.provider_config ?? null,
    provider_status: row.provider_status || "manual",
    last_success_at: toIso(row.last_success_at),
    last_sync_created:
      row.last_sync_created === null || row.last_sync_created === undefined
        ? null
        : Number(row.last_sync_created),
    last_error_at: toIso(row.last_error_at),
    last_error: row.last_error ?? null,
    document_count: Number(row.document_count ?? 0),
  };
}

@Injectable()
export class AdminSourcesService {
  constructor(
    private readonly db: PostgresService,
    private readonly documents: DocumentsService,
  ) {}

  async listTargets(search?: string): Promise<AdminSourceTargetsResponse> {
    const [usersRes, tenantsRes, membershipsRes, globalStatsRes] = await Promise.all([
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
      this.db.query<AdminWorkspaceSummaryRow>(this.buildWorkspaceSummarySql("")),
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
      this.db.query<{
        unique_sources: number;
        total_documents: number;
      }>(
        `SELECT
           (SELECT count(DISTINCT source_id)::int FROM tenant_sources) AS unique_sources,
           (SELECT count(*)::int FROM documents) AS total_documents`,
      ),
    ]);

    const workspaceById = new Map<string, AdminSourceWorkspaceSummary>();
    const personalByOwner = new Map<string, AdminSourceWorkspaceSummary>();
    const allTeamTenants: AdminSourceWorkspaceSummary[] = [];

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

    const userTeamMap = new Map<string, AdminSourceUserTarget["team_tenants"]>();
    for (const m of membershipsRes.rows) {
      const ws = workspaceById.get(m.tenant_id);
      if (!ws || ws.type !== "team") continue;
      const list = userTeamMap.get(m.user_id) ?? [];
      list.push({
        id: ws.id,
        name: ws.name,
        role: m.role,
        disabled: ws.disabled,
        source_count: ws.source_count,
        enabled_source_count: ws.enabled_source_count,
        alert_source_count: ws.alert_source_count,
        document_count: ws.document_count,
      });
      userTeamMap.set(m.user_id, list);
    }

    const allUsers: AdminSourceUserTarget[] = usersRes.rows.map((u) => ({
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

    const allWorkspaces = Array.from(workspaceById.values());
    const totalSubscriptions = allWorkspaces.reduce((sum, ws) => sum + ws.source_count, 0);
    const enabledSubscriptions = allWorkspaces.reduce((sum, ws) => sum + ws.enabled_source_count, 0);
    const mp2rssSubscriptions = allWorkspaces.reduce((sum, ws) => sum + ws.mp2rss_source_count, 0);
    const mcpSubscriptions = allWorkspaces.reduce((sum, ws) => sum + ws.mcp_source_count, 0);
    const alertSubscriptions = allWorkspaces.reduce((sum, ws) => sum + ws.alert_source_count, 0);
    const usersWithSources = allUsers.filter((u) => (u.personal_tenant?.source_count ?? 0) > 0).length;
    const teamTenantsWithSources = allTeamTenants.filter((t) => t.source_count > 0).length;
    const globalRow = globalStatsRes.rows[0] ?? { unique_sources: 0, total_documents: 0 };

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
        total_subscriptions: totalSubscriptions,
        unique_sources: Number(globalRow.unique_sources ?? 0),
        enabled_subscriptions: enabledSubscriptions,
        mp2rss_subscriptions: mp2rssSubscriptions,
        mcp_subscriptions: mcpSubscriptions,
        alert_subscriptions: alertSubscriptions,
        total_documents: Number(globalRow.total_documents ?? 0),
        users_with_sources: usersWithSources,
        total_users: allUsers.length,
        team_tenants_with_sources: teamTenantsWithSources,
        total_team_tenants: allTeamTenants.length,
      },
    };
  }

  async listSources(params: {
    tenantId?: string;
    userId?: string;
    provider?: string;
    status?: string;
    search?: string;
  }): Promise<AdminSourcesListResponse> {
    const tenantId = params.tenantId?.trim() || "";
    const userId = params.userId?.trim() || "";
    const provider = params.provider?.trim() || "";
    const status = params.status?.trim() || "";
    const search = params.search?.trim() || "";

    if (tenantId) {
      const targetTenant = await this.getAdminWorkspaceSummary(tenantId);
      if (!targetTenant) {
        throw new NotFoundException({
          code: "TENANT_NOT_FOUND",
          message: "目标工作空间不存在",
        });
      }
      const [targetUser, groups, items] = await Promise.all([
        userId
          ? this.getAdminUserTarget(userId)
          : targetTenant.type === "personal"
            ? this.getAdminUserTarget(targetTenant.owner_user_id)
            : Promise.resolve(null),
        this.listTenantGroups(tenantId),
        this.queryAdminSourceRows({ tenantId, provider, status, search }),
      ]);
      return {
        items,
        groups,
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
          groups: [],
          target_tenant: null,
          target_user: targetUser,
          personal_tenant_initialized: false,
        };
      }
      const personalTenantId = targetUser.personal_tenant.id;
      const [groups, items] = await Promise.all([
        this.listTenantGroups(personalTenantId),
        this.queryAdminSourceRows({ tenantId: personalTenantId, provider, status, search }),
      ]);
      return {
        items,
        groups,
        target_tenant: targetUser.personal_tenant,
        target_user: targetUser,
        personal_tenant_initialized: true,
      };
    }

    const items = await this.queryAdminSourceRows({ provider, status, search });
    return {
      items,
      groups: [],
      target_tenant: null,
      target_user: null,
    };
  }

  async listDocuments(dto: AdminListSourceDocumentsDto) {
    const tenantId = dto.tenantId?.trim();
    if (!tenantId) {
      throw new BadRequestException("请指定目标工作空间 tenantId");
    }
    await this.assertTenantExists(tenantId);

    const query: ListDocumentsDto = {
      source_id: dto.sourceId?.trim() || dto.source_id?.trim() || undefined,
      group_id: dto.groupId?.trim() || dto.group_id?.trim() || undefined,
      search: dto.search?.trim() || undefined,
      summary_status: dto.summary_status,
      limit: Math.min(Math.max(Math.trunc(dto.limit ?? 30), 1), 100),
      offset: Math.max(Math.trunc(dto.offset ?? 0), 0),
    };
    return this.documents.list(tenantId, query);
  }

  async getDocument(tenantId: string | undefined, documentId: string) {
    const normalizedTenantId = tenantId?.trim();
    if (!normalizedTenantId) {
      throw new BadRequestException("请指定目标工作空间 tenantId");
    }
    await this.assertTenantExists(normalizedTenantId);
    return this.documents.get(normalizedTenantId, documentId);
  }

  private async assertTenantExists(tenantId: string): Promise<void> {
    const res = await this.db.query<{ id: string }>("SELECT id FROM tenants WHERE id = $1", [tenantId]);
    if (!res.rowCount) {
      throw new NotFoundException({
        code: "TENANT_NOT_FOUND",
        message: "目标工作空间不存在",
      });
    }
  }

  private buildWorkspaceSummarySql(whereClause: string): string {
    return `WITH source_stats AS (
              SELECT ts.tenant_id,
                     count(*)::int AS source_count,
                     count(*) FILTER (WHERE ts.enabled)::int AS enabled_source_count,
                     count(*) FILTER (WHERE b.provider = 'mp2rss')::int AS mp2rss_source_count,
                     count(*) FILTER (WHERE b.provider = 'mcp')::int AS mcp_source_count,
                     count(*) FILTER (WHERE ${ALERT_STATUS_EXPR})::int AS alert_source_count
              FROM tenant_sources ts
              JOIN sources s ON s.id = ts.source_id
              LEFT JOIN LATERAL (
                SELECT provider, status, sync_active_at
                FROM source_provider_bindings b0
                WHERE b0.source_id = s.id AND b0.enabled
                ORDER BY b0.priority LIMIT 1
              ) b ON true
              GROUP BY ts.tenant_id
            ),
            doc_stats AS (
              SELECT ts.tenant_id, count(DISTINCT d.id)::int AS document_count
              FROM tenant_sources ts
              JOIN documents d
                ON d.source_id = ts.source_id
               AND (d.owner_tenant_id = ts.tenant_id OR d.owner_tenant_id IS NULL)
              WHERE NOT EXISTS (
                SELECT 1 FROM tenant_document_exclusions ex
                WHERE ex.tenant_id = ts.tenant_id AND ex.document_id = d.id
              )
              GROUP BY ts.tenant_id
            )
            SELECT t.id, t.name, t.type, t.disabled, t.owner_user_id,
                   owner_u.display_name AS owner_display_name,
                   owner_u.username AS owner_username,
                   owner_u.employee_no AS owner_employee_no,
                   (SELECT count(*)::int FROM tenant_members tm
                    WHERE tm.tenant_id = t.id AND tm.status = 'active') AS member_count,
                   COALESCE(ss.source_count, 0)::int AS source_count,
                   COALESCE(ss.enabled_source_count, 0)::int AS enabled_source_count,
                   COALESCE(ss.mp2rss_source_count, 0)::int AS mp2rss_source_count,
                   COALESCE(ss.mcp_source_count, 0)::int AS mcp_source_count,
                   COALESCE(ss.alert_source_count, 0)::int AS alert_source_count,
                   COALESCE(ds.document_count, 0)::int AS document_count
            FROM tenants t
            LEFT JOIN users owner_u ON owner_u.id = t.owner_user_id
            LEFT JOIN source_stats ss ON ss.tenant_id = t.id
            LEFT JOIN doc_stats ds ON ds.tenant_id = t.id
            ${whereClause}
            ORDER BY t.disabled ASC,
                     CASE WHEN t.type = 'team' THEN 0 ELSE 1 END,
                     t.created_at ASC`;
  }

  private async getAdminWorkspaceSummary(tenantId: string): Promise<AdminSourceWorkspaceSummary | null> {
    const res = await this.db.query<AdminWorkspaceSummaryRow>(
      this.buildWorkspaceSummarySql("WHERE t.id = $1"),
      [tenantId],
    );
    return res.rowCount ? toWorkspaceSummary(res.rows[0]) : null;
  }

  private async getAdminUserTarget(userId: string): Promise<AdminSourceUserTarget | null> {
    const [userRes, personalRes, teamsRes] = await Promise.all([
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
         WHERE id = $1`,
        [userId],
      ),
      this.db.query<AdminWorkspaceSummaryRow>(
        `${this.buildWorkspaceSummarySql("WHERE t.owner_user_id = $1 AND t.type = 'personal'")} LIMIT 1`,
        [userId],
      ),
      this.db.query<AdminWorkspaceSummaryRow & { member_role: TenantRole }>(
        `WITH source_stats AS (
           SELECT ts.tenant_id,
                  count(*)::int AS source_count,
                  count(*) FILTER (WHERE ts.enabled)::int AS enabled_source_count,
                  count(*) FILTER (WHERE b.provider = 'mp2rss')::int AS mp2rss_source_count,
                  count(*) FILTER (WHERE b.provider = 'mcp')::int AS mcp_source_count,
                  count(*) FILTER (WHERE ${ALERT_STATUS_EXPR})::int AS alert_source_count
           FROM tenant_sources ts
           JOIN sources s ON s.id = ts.source_id
           LEFT JOIN LATERAL (
             SELECT provider, status, sync_active_at
             FROM source_provider_bindings b0
             WHERE b0.source_id = s.id AND b0.enabled
             ORDER BY b0.priority LIMIT 1
           ) b ON true
           GROUP BY ts.tenant_id
         ),
         doc_stats AS (
           SELECT ts.tenant_id, count(DISTINCT d.id)::int AS document_count
           FROM tenant_sources ts
           JOIN documents d
             ON d.source_id = ts.source_id
            AND (d.owner_tenant_id = ts.tenant_id OR d.owner_tenant_id IS NULL)
           WHERE NOT EXISTS (
             SELECT 1 FROM tenant_document_exclusions ex
             WHERE ex.tenant_id = ts.tenant_id AND ex.document_id = d.id
           )
           GROUP BY ts.tenant_id
         )
         SELECT t.id, t.name, t.type, t.disabled, t.owner_user_id,
                owner_u.display_name AS owner_display_name,
                owner_u.username AS owner_username,
                owner_u.employee_no AS owner_employee_no,
                tm.role AS member_role,
                0::int AS member_count,
                COALESCE(ss.source_count, 0)::int AS source_count,
                COALESCE(ss.enabled_source_count, 0)::int AS enabled_source_count,
                COALESCE(ss.mp2rss_source_count, 0)::int AS mp2rss_source_count,
                COALESCE(ss.mcp_source_count, 0)::int AS mcp_source_count,
                COALESCE(ss.alert_source_count, 0)::int AS alert_source_count,
                COALESCE(ds.document_count, 0)::int AS document_count
         FROM tenant_members tm
         JOIN tenants t ON t.id = tm.tenant_id
         LEFT JOIN users owner_u ON owner_u.id = t.owner_user_id
         LEFT JOIN source_stats ss ON ss.tenant_id = t.id
         LEFT JOIN doc_stats ds ON ds.tenant_id = t.id
         WHERE tm.user_id = $1 AND tm.status = 'active' AND t.type = 'team'
         ORDER BY tm.joined_at ASC`,
        [userId],
      ),
    ]);

    if (!userRes.rowCount) return null;
    const u = userRes.rows[0];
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
      team_tenants: teamsRes.rows.map((t) => ({
        id: t.id,
        name: t.name,
        role: t.member_role,
        disabled: Boolean(t.disabled),
        source_count: Number(t.source_count ?? 0),
        enabled_source_count: Number(t.enabled_source_count ?? 0),
        alert_source_count: Number(t.alert_source_count ?? 0),
        document_count: Number(t.document_count ?? 0),
      })),
    };
  }

  private async listTenantGroups(tenantId: string): Promise<AdminSourceGroupItem[]> {
    const res = await this.db.query<AdminSourceGroupItem>(
      `SELECT g.id, g.tenant_id, g.name, g.description, g.color,
              count(ts.id)::int AS source_count,
              count(ts.id) FILTER (WHERE ts.enabled)::int AS enabled_source_count
       FROM source_groups g
       LEFT JOIN tenant_sources ts
         ON ts.group_id = g.id AND ts.tenant_id = $1
       WHERE g.tenant_id = $1
       GROUP BY g.id
       ORDER BY g.created_at ASC`,
      [tenantId],
    );
    return res.rows.map((row) => ({
      id: row.id,
      tenant_id: row.tenant_id,
      name: row.name,
      description: row.description ?? "",
      color: row.color ?? "#16a085",
      source_count: Number(row.source_count ?? 0),
      enabled_source_count: Number(row.enabled_source_count ?? 0),
    }));
  }

  private async queryAdminSourceRows(filters: {
    tenantId?: string;
    provider?: string;
    status?: string;
    search?: string;
  }): Promise<AdminSourceItem[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    const add = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };

    if (filters.tenantId) {
      conditions.push(`ts.tenant_id = ${add(filters.tenantId)}`);
    }

    if (filters.provider === "mp2rss") {
      conditions.push("b.provider = 'mp2rss'");
    } else if (filters.provider === "mcp") {
      conditions.push("(b.provider = 'mcp' OR s.platform = 'web_site')");
    } else if (filters.provider === "manual") {
      conditions.push("(b.provider IS NULL OR b.provider NOT IN ('mp2rss', 'mcp')) AND s.platform <> 'web_site'");
    }

    if (filters.status === "paused") {
      conditions.push("ts.enabled = FALSE");
    } else if (filters.status === "enabled") {
      conditions.push("ts.enabled = TRUE");
    } else if (filters.status === "alert") {
      conditions.push(ALERT_STATUS_EXPR);
    } else if (filters.status === "syncing") {
      conditions.push(`(${MCP_SYNCING_EXPR} OR (ts.enabled AND b.status = 'syncing'))`);
    } else if (filters.status === "active") {
      conditions.push(`ts.enabled = TRUE AND NOT ${MCP_SYNCING_EXPR} AND COALESCE(b.status, 'manual') = 'active'`);
    }

    if (filters.search) {
      const p = add(`%${filters.search}%`);
      conditions.push(
        `(COALESCE(NULLIF(ts.alias_name, ''), s.name) ILIKE ${p}
          OR s.name ILIKE ${p}
          OR COALESCE(b.provider_config->>'site_url', '') ILIKE ${p}
          OR COALESCE(b.provider_config->>'site_name', '') ILIKE ${p}
          OR COALESCE(b.provider_config->>'skill', '') ILIKE ${p}
          OR COALESCE(g.name, '') ILIKE ${p}
          OR t.name ILIKE ${p}
          OR COALESCE(owner_u.display_name, '') ILIKE ${p}
          OR COALESCE(owner_u.username, '') ILIKE ${p}
          OR COALESCE(owner_u.employee_no, '') ILIKE ${p})`,
      );
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const result = await this.db.query<AdminSourceRow>(
      `SELECT ts.id AS tenant_source_id,
              ts.tenant_id,
              t.name AS tenant_name,
              t.type AS tenant_type,
              t.disabled AS tenant_disabled,
              t.owner_user_id,
              owner_u.display_name AS owner_display_name,
              owner_u.username AS owner_username,
              owner_u.employee_no AS owner_employee_no,
              ts.created_by_user_id,
              creator_u.display_name AS created_by_display_name,
              creator_u.username AS created_by_username,
              s.id,
              ts.group_id,
              s.platform,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS name,
              s.canonical_key,
              ts.enabled,
              ts.priority,
              s.poll_interval_sec,
              s.next_poll_at,
              s.last_document_at,
              ts.created_at,
              ts.updated_at,
              g.name AS group_name,
              g.color AS group_color,
              b.id AS binding_id,
              b.provider,
              b.provider_source_id,
              b.provider_config->>'mp_avatar_url' AS avatar_url,
              b.provider_config->>'site_url' AS site_url,
              NULLIF(btrim(b.provider_config->>'site_name'), '') AS site_name,
              b.provider_config->>'profile_status' AS profile_status,
              b.provider_config->>'skill' AS skill,
              b.provider_config->>'skill_version' AS skill_version,
              b.provider_config->>'skill_origin' AS skill_origin,
              CASE WHEN b.provider = 'mcp' THEN b.provider_config ELSE NULL END AS provider_config,
              ${PROVIDER_STATUS_EXPR} AS provider_status,
              b.last_success_at,
              b.last_sync_created,
              b.last_error_at,
              b.last_error,
              (SELECT count(*)::int FROM documents d
               WHERE d.source_id = s.id
                 AND (d.owner_tenant_id = ts.tenant_id OR d.owner_tenant_id IS NULL)
                 AND NOT EXISTS (
                   SELECT 1 FROM tenant_document_exclusions ex
                   WHERE ex.tenant_id = ts.tenant_id AND ex.document_id = d.id
                 )) AS document_count
       FROM tenant_sources ts
       JOIN tenants t ON t.id = ts.tenant_id
       LEFT JOIN users owner_u ON owner_u.id = t.owner_user_id
       LEFT JOIN users creator_u ON creator_u.id = ts.created_by_user_id
       JOIN sources s ON s.id = ts.source_id
       LEFT JOIN source_groups g ON g.id = ts.group_id AND g.tenant_id = ts.tenant_id
       LEFT JOIN LATERAL (
         SELECT * FROM source_provider_bindings b0 WHERE b0.source_id = s.id AND b0.enabled
         ORDER BY b0.priority LIMIT 1
       ) b ON true
       ${whereClause}
       ORDER BY ts.enabled DESC,
                CASE WHEN ${ALERT_STATUS_EXPR} THEN 0 ELSE 1 END,
                ts.updated_at DESC,
                COALESCE(NULLIF(ts.alias_name, ''), s.name) ASC`,
      params,
    );
    return result.rows.map(toAdminSourceItem);
  }
}
