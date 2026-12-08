import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { AuthAuditService } from "../auth/auth.audit.service";
import { randomToken, sha256Hex } from "../auth/auth.crypto";
import { normalizeEmployeeNo, PublicUser, RequestMeta, UserRow } from "../auth/auth.types";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import {
  buildCustomPermissionsFromTarget,
  CustomPermissionsPatch,
  PERMISSION_DEFINITIONS,
  resolveEffectivePermissions,
  ROLE_DEFAULT_PERMISSIONS,
  sanitizeCustomPermissions,
  TenantInvitationRow,
  TenantMemberRow,
  TenantPermission,
  TenantRequestContext,
  TenantRole,
  TenantRow,
  TenantSummary,
} from "./tenant.types";
import {
  AddTenantMemberDto,
  CreateTenantDto,
  CreateTenantInvitationDto,
  UpdateTenantDto,
  UpdateTenantMemberDto,
} from "./tenants.dto";

const EMPLOYEE_NO_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,63}$/;
const PRE_INVITE_TTL_DAYS = 30;

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date().toISOString();
  return value instanceof Date ? value.toISOString() : String(value);
}

interface JoinedMemberRow extends TenantMemberRow {
  tenant_name: string;
  tenant_slug: string | null;
  tenant_type: "personal" | "team";
  tenant_owner_user_id: string;
  tenant_disabled: boolean;
  tenant_created_at: Date | string;
  tenant_updated_at: Date | string;
}

@Injectable()
export class TenantsService {
  constructor(
    private readonly db: PostgresService,
    private readonly audit: AuthAuditService,
  ) {}

  /**
   * Called on user login / OIDC JIT / bootstrap to ensure the user has a personal workspace
   * and automatically redeem any pending employee_no pre-invitations.
   */
  async ensurePersonalTenantAndRedeemInvitations(
    user: PublicUser,
    meta?: RequestMeta,
    preferredTenantId?: string | null,
  ): Promise<{ defaultTenantId: string; activeTenantId: string; redeemedTenantIds: string[] }> {
    const result = await this.db.transaction(async (client) => {
      // Lock user row to prevent duplicate personal tenant creation under concurrent logins
      const userRes = await client.query<{ id: string; default_tenant_id: string | null; display_name: string; employee_no: string | null }>(
        "SELECT id, default_tenant_id, display_name, employee_no FROM users WHERE id = $1 FOR UPDATE",
        [user.id],
      );
      const userRow = userRes.rows[0];
      let defaultTenantId = userRow?.default_tenant_id ?? user.defaultTenantId ?? null;

      // Verify existing defaultTenantId is still an active membership
      if (defaultTenantId) {
        const checkRes = await client.query<{ tenant_id: string }>(
          `SELECT tm.tenant_id
           FROM tenant_members tm
           JOIN tenants t ON t.id = tm.tenant_id
           WHERE tm.tenant_id = $1 AND tm.user_id = $2 AND tm.status = 'active' AND t.disabled = FALSE
           LIMIT 1`,
          [defaultTenantId, user.id],
        );
        if (!checkRes.rowCount) {
          defaultTenantId = null;
        }
      }

      if (!defaultTenantId) {
        // Look for an existing personal tenant owned by this user
        const existingPersonal = await client.query<{ id: string }>(
          `SELECT t.id
           FROM tenants t
           JOIN tenant_members tm ON tm.tenant_id = t.id AND tm.user_id = $1
           WHERE t.owner_user_id = $1 AND t.type = 'personal' AND t.disabled = FALSE AND tm.status = 'active'
           ORDER BY t.created_at ASC
           LIMIT 1`,
          [user.id],
        );
        if (existingPersonal.rowCount) {
          defaultTenantId = existingPersonal.rows[0].id;
        } else {
          const tenantId = createId("tnt");
          const workspaceName = `${(userRow?.display_name || user.displayName || user.username).trim()}的工作空间`.slice(0, 64);
          await client.query(
            `INSERT INTO tenants (id, name, type, owner_user_id, disabled)
             VALUES ($1, $2, 'personal', $3, FALSE)`,
            [tenantId, workspaceName, user.id],
          );
          await client.query(
            `INSERT INTO tenant_members (id, tenant_id, user_id, role, status)
             VALUES ($1, $2, $3, 'owner', 'active')
             ON CONFLICT (tenant_id, user_id) DO NOTHING`,
            [createId("tmb"), tenantId, user.id],
          );
          defaultTenantId = tenantId;
        }
        await client.query(
          "UPDATE users SET default_tenant_id = $2, updated_at = now() WHERE id = $1",
          [user.id, defaultTenantId],
        );
      }

      const redeemedTenantIds: string[] = [];
      const empNo = normalizeEmployeeNo(userRow?.employee_no ?? user.employeeNo);
      if (empNo) {
        const pendingInvites = await client.query<TenantInvitationRow>(
          `SELECT *
           FROM tenant_invitations
           WHERE invite_type = 'employee_no'
             AND target_employee_no = $1
             AND revoked_at IS NULL
             AND expires_at > now()
             AND (max_uses = 0 OR used_count < max_uses)
           ORDER BY created_at ASC
           FOR UPDATE`,
          [empNo],
        );

        for (const invite of pendingInvites.rows) {
          const tenantOk = await client.query<{ id: string }>(
            "SELECT id FROM tenants WHERE id = $1 AND disabled = FALSE",
            [invite.tenant_id],
          );
          if (!tenantOk.rowCount) continue;

          const existingMember = await client.query<{ id: string; status: string }>(
            "SELECT id, status FROM tenant_members WHERE tenant_id = $1 AND user_id = $2",
            [invite.tenant_id, user.id],
          );
          if (!existingMember.rowCount) {
            await client.query(
              `INSERT INTO tenant_members
               (id, tenant_id, user_id, role, custom_permissions, status, invited_by_user_id)
               VALUES ($1, $2, $3, $4, $5::jsonb, 'active', $6)`,
              [
                createId("tmb"),
                invite.tenant_id,
                user.id,
                invite.role,
                invite.custom_permissions ? JSON.stringify(invite.custom_permissions) : null,
                invite.created_by_user_id,
              ],
            );
            redeemedTenantIds.push(invite.tenant_id);
          } else if (existingMember.rows[0].status !== "active") {
            await client.query(
              `UPDATE tenant_members
               SET role = $2, custom_permissions = $3::jsonb, status = 'active', updated_at = now()
               WHERE id = $1`,
              [
                existingMember.rows[0].id,
                invite.role,
                invite.custom_permissions ? JSON.stringify(invite.custom_permissions) : null,
              ],
            );
            redeemedTenantIds.push(invite.tenant_id);
          }
          await client.query(
            "UPDATE tenant_invitations SET used_count = used_count + 1 WHERE id = $1",
            [invite.id],
          );
        }
      }

      let activeTenantId = defaultTenantId;
      if (preferredTenantId && preferredTenantId !== defaultTenantId) {
        const prefCheck = await client.query<{ tenant_id: string }>(
          `SELECT tm.tenant_id
           FROM tenant_members tm
           JOIN tenants t ON t.id = tm.tenant_id
           WHERE tm.tenant_id = $1 AND tm.user_id = $2 AND tm.status = 'active' AND t.disabled = FALSE
           LIMIT 1`,
          [preferredTenantId, user.id],
        );
        if (prefCheck.rowCount) {
          activeTenantId = preferredTenantId;
        }
      }

      return { defaultTenantId, activeTenantId, redeemedTenantIds };
    });

    for (const tenantId of result.redeemedTenantIds) {
      await this.audit.record({
        eventType: "tenant.invitation.auto_redeemed",
        tenantId,
        userId: user.id,
        employeeNo: user.employeeNo,
        meta,
        detail: { tenantId },
      });
    }

    return result;
  }

  /**
   * Ensures a target user has a personal workspace (used when platform admins
   * pre-configure MCP service tokens for users who have not logged in yet).
   */
  async ensurePersonalTenantForUser(userId: string): Promise<{
    id: string;
    name: string;
    disabled: boolean;
    created: boolean;
    user: {
      id: string;
      username: string;
      displayName: string;
      employeeNo: string | null;
      disabled: boolean;
    };
  }> {
    return this.db.transaction(async (client) => {
      const userRes = await client.query<{
        id: string;
        username: string;
        display_name: string;
        employee_no: string | null;
        default_tenant_id: string | null;
        disabled: boolean;
      }>(
        `SELECT id, username, display_name, employee_no, default_tenant_id, disabled
         FROM users
         WHERE id = $1
         FOR UPDATE`,
        [userId],
      );
      if (!userRes.rowCount) {
        throw new NotFoundException("目标用户不存在");
      }
      const userRow = userRes.rows[0];
      const userSummary = {
        id: userRow.id,
        username: userRow.username,
        displayName: userRow.display_name,
        employeeNo: userRow.employee_no,
        disabled: Boolean(userRow.disabled),
      };

      const existing = await client.query<{ id: string; name: string; disabled: boolean }>(
        `SELECT id, name, disabled
         FROM tenants
         WHERE owner_user_id = $1 AND type = 'personal'
         ORDER BY created_at ASC
         LIMIT 1`,
        [userId],
      );
      if (existing.rowCount) {
        const tenant = existing.rows[0];
        await client.query(
          `INSERT INTO tenant_members (id, tenant_id, user_id, role, status)
           VALUES ($1, $2, $3, 'owner', 'active')
           ON CONFLICT (tenant_id, user_id) DO NOTHING`,
          [createId("tmb"), tenant.id, userId],
        );
        if (!userRow.default_tenant_id && !tenant.disabled) {
          await client.query(
            "UPDATE users SET default_tenant_id = $2, updated_at = now() WHERE id = $1",
            [userId, tenant.id],
          );
        }
        return {
          id: tenant.id,
          name: tenant.name,
          disabled: Boolean(tenant.disabled),
          created: false,
          user: userSummary,
        };
      }

      if (userRow.disabled) {
        throw new BadRequestException("该用户账号已停用，无法为其初始化个人工作空间并创建服务令牌");
      }

      const tenantId = createId("tnt");
      const workspaceName = `${(userRow.display_name || userRow.username).trim()}的工作空间`.slice(0, 64);
      await client.query(
        `INSERT INTO tenants (id, name, type, owner_user_id, disabled)
         VALUES ($1, $2, 'personal', $3, FALSE)`,
        [tenantId, workspaceName, userId],
      );
      await client.query(
        `INSERT INTO tenant_members (id, tenant_id, user_id, role, status)
         VALUES ($1, $2, $3, 'owner', 'active')
         ON CONFLICT (tenant_id, user_id) DO NOTHING`,
        [createId("tmb"), tenantId, userId],
      );
      if (!userRow.default_tenant_id) {
        await client.query(
          "UPDATE users SET default_tenant_id = $2, updated_at = now() WHERE id = $1",
          [userId, tenantId],
        );
      }

      return {
        id: tenantId,
        name: workspaceName,
        disabled: false,
        created: true,
        user: userSummary,
      };
    });
  }

  async listUserTenants(userId: string): Promise<TenantSummary[]> {
    const res = await this.db.query<{
      id: string;
      name: string;
      slug: string | null;
      type: "personal" | "team";
      owner_user_id: string;
      role: TenantRole;
      member_count: number;
      created_at: Date | string;
    }>(
      `SELECT t.id, t.name, t.slug, t.type, t.owner_user_id, tm.role, t.created_at,
              (SELECT count(*)::int FROM tenant_members tm2 WHERE tm2.tenant_id = t.id AND tm2.status = 'active') AS member_count
       FROM tenant_members tm
       JOIN tenants t ON t.id = tm.tenant_id
       WHERE tm.user_id = $1 AND tm.status = 'active' AND t.disabled = FALSE
       ORDER BY CASE WHEN t.type = 'personal' AND t.owner_user_id = $1 THEN 0 ELSE 1 END,
                tm.joined_at ASC`,
      [userId],
    );
    return res.rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      type: row.type,
      ownerUserId: row.owner_user_id,
      role: row.role,
      memberCount: row.member_count,
      createdAt: toIso(row.created_at),
    }));
  }

  async resolveTenantContext(
    userId: string,
    requestedTenantId?: string | null,
    sessionActiveTenantId?: string | null,
  ): Promise<TenantRequestContext | null> {
    const cleanHeaderTenant = requestedTenantId?.trim() || null;

    if (cleanHeaderTenant) {
      const ctx = await this.loadTenantContextForMember(userId, cleanHeaderTenant);
      if (!ctx) {
        throw new ForbiddenException({
          message: "您无权访问该工作空间或已被移出",
          code: "TENANT_ACCESS_REVOKED",
        });
      }
      return ctx;
    }

    if (sessionActiveTenantId) {
      const ctx = await this.loadTenantContextForMember(userId, sessionActiveTenantId);
      if (ctx) return ctx;
    }

    const fallback = await this.db.query<JoinedMemberRow>(
      `SELECT tm.*,
              t.name AS tenant_name, t.slug AS tenant_slug, t.type AS tenant_type,
              t.owner_user_id AS tenant_owner_user_id, t.disabled AS tenant_disabled,
              t.created_at AS tenant_created_at, t.updated_at AS tenant_updated_at
       FROM tenant_members tm
       JOIN tenants t ON t.id = tm.tenant_id
       LEFT JOIN users u ON u.id = tm.user_id
       WHERE tm.user_id = $1 AND tm.status = 'active' AND t.disabled = FALSE
       ORDER BY CASE WHEN t.id = u.default_tenant_id THEN 0 ELSE 1 END,
                tm.joined_at ASC
       LIMIT 1`,
      [userId],
    );
    if (!fallback.rowCount) return null;
    return this.toTenantContext(fallback.rows[0]);
  }

  private async loadTenantContextForMember(
    userId: string,
    tenantId: string,
  ): Promise<TenantRequestContext | null> {
    const res = await this.db.query<JoinedMemberRow>(
      `SELECT tm.*,
              t.name AS tenant_name, t.slug AS tenant_slug, t.type AS tenant_type,
              t.owner_user_id AS tenant_owner_user_id, t.disabled AS tenant_disabled,
              t.created_at AS tenant_created_at, t.updated_at AS tenant_updated_at
       FROM tenant_members tm
       JOIN tenants t ON t.id = tm.tenant_id
       WHERE tm.tenant_id = $1 AND tm.user_id = $2 AND tm.status = 'active' AND t.disabled = FALSE
       LIMIT 1`,
      [tenantId, userId],
    );
    if (!res.rowCount) return null;
    return this.toTenantContext(res.rows[0]);
  }

  private toTenantContext(row: JoinedMemberRow): TenantRequestContext {
    const customPermissions = sanitizeCustomPermissions(row.custom_permissions);
    return {
      tenantId: row.tenant_id,
      tenant: {
        id: row.tenant_id,
        name: row.tenant_name,
        slug: row.tenant_slug,
        type: row.tenant_type,
        ownerUserId: row.tenant_owner_user_id,
        disabled: Boolean(row.tenant_disabled),
        createdAt: toIso(row.tenant_created_at),
        updatedAt: toIso(row.tenant_updated_at),
      },
      membership: {
        id: row.id,
        role: row.role,
        customPermissions,
        status: row.status,
        joinedAt: toIso(row.joined_at),
      },
      permissions: resolveEffectivePermissions(row.role, customPermissions),
    };
  }

  async switchTenant(
    user: PublicUser,
    sessionId: string,
    tenantId: string,
    meta: RequestMeta,
  ): Promise<TenantRequestContext> {
    const ctx = await this.loadTenantContextForMember(user.id, tenantId);
    if (!ctx) {
      throw new ForbiddenException({
        message: "您不是该工作空间的成员或访问权限已被撤销",
        code: "TENANT_ACCESS_REVOKED",
      });
    }
    await this.db.query(
      "UPDATE user_sessions SET active_tenant_id = $2 WHERE id = $1",
      [sessionId, tenantId],
    );
    await this.audit.record({
      eventType: "tenant.switched",
      tenantId,
      userId: user.id,
      employeeNo: user.employeeNo,
      actorUserId: user.id,
      meta,
      detail: { tenantName: ctx.tenant.name },
    });
    return ctx;
  }

  async createTeamTenant(
    user: PublicUser,
    dto: CreateTenantDto,
    sessionId: string,
    meta: RequestMeta,
  ): Promise<TenantRequestContext> {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException("工作空间名称不能为空");
    const tenantId = createId("tnt");
    const memberId = createId("tmb");

    await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO tenants (id, name, type, owner_user_id, disabled)
         VALUES ($1, $2, 'team', $3, FALSE)`,
        [tenantId, name, user.id],
      );
      await client.query(
        `INSERT INTO tenant_members (id, tenant_id, user_id, role, status)
         VALUES ($1, $2, $3, 'owner', 'active')`,
        [memberId, tenantId, user.id],
      );
      await client.query(
        "UPDATE user_sessions SET active_tenant_id = $2 WHERE id = $1",
        [sessionId, tenantId],
      );
    });

    await this.audit.record({
      eventType: "tenant.created",
      tenantId,
      userId: user.id,
      employeeNo: user.employeeNo,
      actorUserId: user.id,
      meta,
      detail: { name, type: "team" },
    });

    const ctx = await this.loadTenantContextForMember(user.id, tenantId);
    if (!ctx) throw new NotFoundException("创建工作空间后未能加载上下文");
    return ctx;
  }

  async updateCurrentTenant(
    ctx: TenantRequestContext,
    dto: UpdateTenantDto,
    actor: PublicUser,
    meta: RequestMeta,
  ) {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException("工作空间名称不能为空");
    const res = await this.db.query<TenantRow>(
      "UPDATE tenants SET name = $2, updated_at = now() WHERE id = $1 RETURNING *",
      [ctx.tenantId, name],
    );
    if (!res.rowCount) throw new NotFoundException("工作空间不存在");
    await this.audit.record({
      eventType: "tenant.updated",
      tenantId: ctx.tenantId,
      actorUserId: actor.id,
      meta,
      detail: { oldName: ctx.tenant.name, newName: name },
    });
    const row = res.rows[0];
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      type: row.type,
      ownerUserId: row.owner_user_id,
      disabled: Boolean(row.disabled),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    };
  }

  async transferOwnership(
    ctx: TenantRequestContext,
    targetUserId: string,
    actor: PublicUser,
    meta: RequestMeta,
  ) {
    if (ctx.membership.role !== "owner") {
      throw new ForbiddenException("仅空间所有者可转让所有权");
    }
    if (targetUserId === actor.id) {
      throw new BadRequestException("您已是当前空间所有者");
    }
    await this.db.transaction(async (client) => {
      const targetRes = await client.query<TenantMemberRow>(
        `SELECT * FROM tenant_members
         WHERE tenant_id = $1 AND user_id = $2 AND status = 'active'
         FOR UPDATE`,
        [ctx.tenantId, targetUserId],
      );
      if (!targetRes.rowCount) {
        throw new NotFoundException("目标用户不是本空间的启用成员");
      }
      await client.query(
        `UPDATE tenant_members
         SET role = 'owner', custom_permissions = NULL, updated_at = now()
         WHERE tenant_id = $1 AND user_id = $2`,
        [ctx.tenantId, targetUserId],
      );
      await client.query(
        `UPDATE tenant_members
         SET role = 'admin', custom_permissions = NULL, updated_at = now()
         WHERE tenant_id = $1 AND user_id = $2`,
        [ctx.tenantId, actor.id],
      );
      await client.query(
        "UPDATE tenants SET owner_user_id = $2, updated_at = now() WHERE id = $1",
        [ctx.tenantId, targetUserId],
      );
    });

    await this.audit.record({
      eventType: "tenant.ownership_transferred",
      tenantId: ctx.tenantId,
      userId: targetUserId,
      actorUserId: actor.id,
      meta,
      detail: { fromUserId: actor.id, toUserId: targetUserId },
    });
    return { ok: true, ownerUserId: targetUserId };
  }

  async deleteCurrentTenant(
    ctx: TenantRequestContext,
    actor: PublicUser,
    sessionId: string,
    meta: RequestMeta,
  ) {
    if (ctx.membership.role !== "owner") {
      throw new ForbiddenException("仅空间所有者可解散工作空间");
    }
    if (ctx.tenant.type === "personal") {
      throw new BadRequestException("个人默认工作空间不支持解散");
    }

    await this.db.transaction(async (client) => {
      await client.query(
        "UPDATE user_sessions SET active_tenant_id = NULL WHERE active_tenant_id = $1",
        [ctx.tenantId],
      );
      await client.query(
        "UPDATE users SET default_tenant_id = NULL WHERE default_tenant_id = $1",
        [ctx.tenantId],
      );
      await client.query("DELETE FROM tenants WHERE id = $1", [ctx.tenantId]);
    });

    const fallback = await this.ensurePersonalTenantAndRedeemInvitations(actor, meta);
    await this.db.query(
      "UPDATE user_sessions SET active_tenant_id = $2 WHERE id = $1",
      [sessionId, fallback.activeTenantId],
    );

    await this.audit.record({
      eventType: "tenant.deleted",
      tenantId: ctx.tenantId,
      actorUserId: actor.id,
      meta,
      detail: { name: ctx.tenant.name },
    });
    return { ok: true, nextTenantId: fallback.activeTenantId };
  }

  async leaveCurrentTenant(
    ctx: TenantRequestContext,
    actor: PublicUser,
    sessionId: string,
    meta: RequestMeta,
  ) {
    if (ctx.membership.role === "owner") {
      throw new BadRequestException("空间所有者不能直接退出，请先转让所有权或解散该空间");
    }
    await this.db.transaction(async (client) => {
      await client.query(
        "DELETE FROM tenant_members WHERE tenant_id = $1 AND user_id = $2",
        [ctx.tenantId, actor.id],
      );
      await client.query(
        "UPDATE user_sessions SET active_tenant_id = NULL WHERE user_id = $1 AND active_tenant_id = $2",
        [actor.id, ctx.tenantId],
      );
    });

    const fallback = await this.ensurePersonalTenantAndRedeemInvitations(actor, meta);
    await this.db.query(
      "UPDATE user_sessions SET active_tenant_id = $2 WHERE id = $1",
      [sessionId, fallback.activeTenantId],
    );

    await this.audit.record({
      eventType: "tenant.member.left",
      tenantId: ctx.tenantId,
      userId: actor.id,
      employeeNo: actor.employeeNo,
      actorUserId: actor.id,
      meta,
      detail: { tenantName: ctx.tenant.name },
    });
    return { ok: true, nextTenantId: fallback.activeTenantId };
  }

  // ==================== MEMBERS & PERMISSIONS ====================

  async searchUserDirectory(ctx: TenantRequestContext, rawQuery: string) {
    const q = rawQuery.trim();
    if (!q) return { items: [] };
    const like = `%${q}%`;
    const upper = q.toUpperCase();
    const res = await this.db.query<{
      id: string;
      username: string;
      display_name: string;
      employee_no: string | null;
      department: string | null;
      member_role: TenantRole | null;
      member_status: string | null;
    }>(
      `SELECT u.id, u.username, u.display_name, u.employee_no, u.department,
              tm.role AS member_role, tm.status AS member_status
       FROM users u
       LEFT JOIN tenant_members tm ON tm.tenant_id = $1 AND tm.user_id = u.id
       WHERE u.disabled = FALSE
         AND (u.employee_no = $2 OR u.username ILIKE $3 OR u.display_name ILIKE $3 OR COALESCE(u.employee_no, '') ILIKE $3)
       ORDER BY CASE WHEN u.employee_no = $2 THEN 0 ELSE 1 END, u.display_name ASC
       LIMIT 10`,
      [ctx.tenantId, upper, like],
    );
    return {
      items: res.rows.map((row) => ({
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        employeeNo: row.employee_no,
        department: row.department,
        isMember: row.member_status === "active",
        memberRole: row.member_role,
      })),
    };
  }

  async listMembers(tenantId: string) {
    const res = await this.db.query<
      TenantMemberRow & {
        username: string;
        display_name: string;
        employee_no: string | null;
        email: string | null;
        department: string | null;
        user_disabled: boolean;
        invited_by_name: string | null;
      }
    >(
      `SELECT tm.*,
              u.username, u.display_name, u.employee_no, u.email, u.department, u.disabled AS user_disabled,
              inv.display_name AS invited_by_name
       FROM tenant_members tm
       JOIN users u ON u.id = tm.user_id
       LEFT JOIN users inv ON inv.id = tm.invited_by_user_id
       WHERE tm.tenant_id = $1
       ORDER BY CASE tm.role
         WHEN 'owner' THEN 0
         WHEN 'admin' THEN 1
         WHEN 'editor' THEN 2
         ELSE 3
       END, tm.joined_at ASC`,
      [tenantId],
    );

    return {
      items: res.rows.map((row) => {
        const customPermissions = sanitizeCustomPermissions(row.custom_permissions);
        return {
          id: row.id,
          tenantId: row.tenant_id,
          userId: row.user_id,
          username: row.username,
          displayName: row.display_name,
          employeeNo: row.employee_no,
          email: row.email,
          department: row.department,
          userDisabled: Boolean(row.user_disabled),
          role: row.role,
          customPermissions,
          permissions: resolveEffectivePermissions(row.role, customPermissions),
          status: row.status,
          invitedByName: row.invited_by_name,
          joinedAt: toIso(row.joined_at),
          updatedAt: toIso(row.updated_at),
        };
      }),
      permissionDefinitions: PERMISSION_DEFINITIONS,
      roleDefaults: ROLE_DEFAULT_PERMISSIONS,
    };
  }

  async addMember(
    ctx: TenantRequestContext,
    dto: AddTenantMemberDto,
    actor: PublicUser,
    meta: RequestMeta,
  ) {
    const targetRole = dto.role;
    const customPermissions = this.resolveRequestedCustomPermissions(targetRole, dto.permissions, dto.customPermissions);
    this.assertCanAssignRoleAndPermissions(ctx, targetRole, customPermissions);

    const empNo = normalizeEmployeeNo(dto.employeeNo);
    if (!dto.userId && !empNo) {
      throw new BadRequestException("请提供目标用户或 OA 工号");
    }
    if (empNo && !EMPLOYEE_NO_PATTERN.test(empNo)) {
      throw new BadRequestException("OA 工号仅支持字母、数字、点、下划线或短横线");
    }

    let targetUser: UserRow | null = null;
    if (dto.userId) {
      const res = await this.db.query<UserRow>("SELECT * FROM users WHERE id = $1 LIMIT 1", [dto.userId]);
      targetUser = res.rows[0] ?? null;
      if (!targetUser) throw new NotFoundException("目标用户不存在");
    } else if (empNo) {
      const res = await this.db.query<UserRow>("SELECT * FROM users WHERE employee_no = $1 LIMIT 1", [empNo]);
      targetUser = res.rows[0] ?? null;
    }

    // Case 1: Target user exists -> add directly & take effect immediately (ADR-3)
    if (targetUser) {
      if (targetUser.disabled) {
        throw new BadRequestException("该用户账号已被平台停用，无法加入工作空间");
      }
      const existing = await this.db.query<TenantMemberRow>(
        "SELECT * FROM tenant_members WHERE tenant_id = $1 AND user_id = $2",
        [ctx.tenantId, targetUser.id],
      );
      if (existing.rowCount && existing.rows[0].status === "active") {
        throw new ConflictException(`「${targetUser.display_name}」已是本空间成员`);
      }

      let memberId: string;
      if (existing.rowCount) {
        memberId = existing.rows[0].id;
        await this.db.query(
          `UPDATE tenant_members
           SET role = $2, custom_permissions = $3::jsonb, status = 'active', invited_by_user_id = $4, updated_at = now()
           WHERE id = $1`,
          [memberId, targetRole, customPermissions ? JSON.stringify(customPermissions) : null, actor.id],
        );
      } else {
        memberId = createId("tmb");
        await this.db.query(
          `INSERT INTO tenant_members
           (id, tenant_id, user_id, role, custom_permissions, status, invited_by_user_id)
           VALUES ($1, $2, $3, $4, $5::jsonb, 'active', $6)`,
          [memberId, ctx.tenantId, targetUser.id, targetRole, customPermissions ? JSON.stringify(customPermissions) : null, actor.id],
        );
      }

      await this.audit.record({
        eventType: "tenant.member.added",
        tenantId: ctx.tenantId,
        userId: targetUser.id,
        employeeNo: targetUser.employee_no,
        actorUserId: actor.id,
        meta,
        detail: { role: targetRole, customPermissions: Boolean(customPermissions) },
      });

      return {
        mode: "added" as const,
        memberId,
        displayName: targetUser.display_name,
        employeeNo: targetUser.employee_no,
        role: targetRole,
        permissions: resolveEffectivePermissions(targetRole, customPermissions),
      };
    }

    // Case 2: Employee has not logged into the platform yet -> create/update employee_no pre-invitation
    const expiresAt = new Date(Date.now() + PRE_INVITE_TTL_DAYS * 24 * 3600_000).toISOString();
    const existingPre = await this.db.query<TenantInvitationRow>(
      `SELECT * FROM tenant_invitations
       WHERE tenant_id = $1 AND invite_type = 'employee_no' AND target_employee_no = $2
         AND revoked_at IS NULL AND expires_at > now() AND (max_uses = 0 OR used_count < max_uses)
       LIMIT 1`,
      [ctx.tenantId, empNo],
    );

    let inviteId: string;
    if (existingPre.rowCount) {
      inviteId = existingPre.rows[0].id;
      await this.db.query(
        `UPDATE tenant_invitations
         SET role = $2, custom_permissions = $3::jsonb, expires_at = $4, created_by_user_id = $5
         WHERE id = $1`,
        [inviteId, targetRole, customPermissions ? JSON.stringify(customPermissions) : null, expiresAt, actor.id],
      );
    } else {
      inviteId = createId("inv");
      await this.db.query(
        `INSERT INTO tenant_invitations
         (id, tenant_id, invite_type, target_employee_no, role, custom_permissions, max_uses, expires_at, created_by_user_id)
         VALUES ($1, $2, 'employee_no', $3, $4, $5::jsonb, 1, $6, $7)`,
        [inviteId, ctx.tenantId, empNo, targetRole, customPermissions ? JSON.stringify(customPermissions) : null, expiresAt, actor.id],
      );
    }

    await this.audit.record({
      eventType: "tenant.invitation.pre_created",
      tenantId: ctx.tenantId,
      employeeNo: empNo,
      actorUserId: actor.id,
      meta,
      detail: { invitationId: inviteId, role: targetRole },
    });

    return {
      mode: "pre_invited" as const,
      invitationId: inviteId,
      employeeNo: empNo,
      role: targetRole,
      expiresAt,
      permissions: resolveEffectivePermissions(targetRole, customPermissions),
    };
  }

  async updateMember(
    ctx: TenantRequestContext,
    memberId: string,
    dto: UpdateTenantMemberDto,
    actor: PublicUser,
    meta: RequestMeta,
  ) {
    const res = await this.db.query<TenantMemberRow & { employee_no: string | null }>(
      `SELECT tm.*, u.employee_no
       FROM tenant_members tm
       JOIN users u ON u.id = tm.user_id
       WHERE tm.id = $1 AND tm.tenant_id = $2`,
      [memberId, ctx.tenantId],
    );
    if (!res.rowCount) {
      throw new NotFoundException("成员不存在");
    }
    const target = res.rows[0];

    if (target.role === "owner") {
      throw new ForbiddenException("不能修改空间所有者的角色或权限，请使用转让所有权功能");
    }
    if (ctx.membership.role !== "owner" && target.role === "admin") {
      throw new ForbiddenException("仅空间所有者可调整其他管理员的权限或状态");
    }

    const nextRole = dto.role ?? target.role;
    const nextCustom =
      dto.permissions !== undefined || dto.customPermissions !== undefined
        ? this.resolveRequestedCustomPermissions(nextRole, dto.permissions, dto.customPermissions)
        : sanitizeCustomPermissions(target.custom_permissions);
    const nextStatus = dto.status ?? target.status;

    if (target.user_id === actor.id) {
      if (nextStatus === "disabled") {
        throw new BadRequestException("不能停用自己在当前空间的成员资格");
      }
      const nextPerms = resolveEffectivePermissions(nextRole, nextCustom);
      if (!nextPerms.includes("members:manage")) {
        throw new BadRequestException("不能移除自己当前的成员管理权限");
      }
    }

    this.assertCanAssignRoleAndPermissions(ctx, nextRole, nextCustom);

    await this.db.query(
      `UPDATE tenant_members
       SET role = $3, custom_permissions = $4::jsonb, status = $5, updated_at = now()
       WHERE id = $1 AND tenant_id = $2`,
      [memberId, ctx.tenantId, nextRole, nextCustom ? JSON.stringify(nextCustom) : null, nextStatus],
    );

    if (nextStatus === "disabled") {
      await this.db.query(
        "UPDATE user_sessions SET active_tenant_id = NULL WHERE user_id = $1 AND active_tenant_id = $2",
        [target.user_id, ctx.tenantId],
      );
    }

    await this.audit.record({
      eventType: "tenant.member.updated",
      tenantId: ctx.tenantId,
      userId: target.user_id,
      employeeNo: target.employee_no,
      actorUserId: actor.id,
      meta,
      detail: {
        roleChanged: target.role !== nextRole ? `${target.role}->${nextRole}` : undefined,
        statusChanged: target.status !== nextStatus ? nextStatus : undefined,
        hasCustomPermissions: Boolean(nextCustom),
      },
    });

    return {
      id: memberId,
      role: nextRole,
      customPermissions: nextCustom,
      permissions: resolveEffectivePermissions(nextRole, nextCustom),
      status: nextStatus,
    };
  }

  async removeMember(
    ctx: TenantRequestContext,
    memberId: string,
    actor: PublicUser,
    meta: RequestMeta,
  ) {
    const res = await this.db.query<TenantMemberRow & { employee_no: string | null }>(
      `SELECT tm.*, u.employee_no
       FROM tenant_members tm
       JOIN users u ON u.id = tm.user_id
       WHERE tm.id = $1 AND tm.tenant_id = $2`,
      [memberId, ctx.tenantId],
    );
    if (!res.rowCount) throw new NotFoundException("成员不存在");
    const target = res.rows[0];

    if (target.role === "owner") {
      throw new ForbiddenException("不能移除空间所有者");
    }
    if (target.user_id === actor.id) {
      throw new BadRequestException("请使用「退出空间」离开当前工作空间");
    }
    if (ctx.membership.role !== "owner" && target.role === "admin") {
      throw new ForbiddenException("仅空间所有者可移除其他管理员");
    }

    await this.db.transaction(async (client) => {
      await client.query("DELETE FROM tenant_members WHERE id = $1 AND tenant_id = $2", [memberId, ctx.tenantId]);
      await client.query(
        "UPDATE user_sessions SET active_tenant_id = NULL WHERE user_id = $1 AND active_tenant_id = $2",
        [target.user_id, ctx.tenantId],
      );
    });

    await this.audit.record({
      eventType: "tenant.member.removed",
      tenantId: ctx.tenantId,
      userId: target.user_id,
      employeeNo: target.employee_no,
      actorUserId: actor.id,
      meta,
      detail: { role: target.role },
    });
    return { ok: true };
  }

  // ==================== INVITATIONS ====================

  async listInvitations(tenantId: string) {
    const res = await this.db.query<
      TenantInvitationRow & { created_by_name: string | null }
    >(
      `SELECT i.*, u.display_name AS created_by_name
       FROM tenant_invitations i
       LEFT JOIN users u ON u.id = i.created_by_user_id
       WHERE i.tenant_id = $1 AND i.revoked_at IS NULL
       ORDER BY i.created_at DESC
       LIMIT 100`,
      [tenantId],
    );
    return {
      items: res.rows.map((row) => {
        const customPermissions = sanitizeCustomPermissions(row.custom_permissions);
        const expired = new Date(row.expires_at).getTime() <= Date.now();
        const exhausted = row.max_uses > 0 && row.used_count >= row.max_uses;
        return {
          id: row.id,
          tenantId: row.tenant_id,
          inviteType: row.invite_type,
          targetEmployeeNo: row.target_employee_no,
          role: row.role,
          customPermissions,
          permissions: resolveEffectivePermissions(row.role, customPermissions),
          maxUses: row.max_uses,
          usedCount: row.used_count,
          expired,
          exhausted,
          active: !expired && !exhausted && !row.revoked_at,
          expiresAt: toIso(row.expires_at),
          createdByName: row.created_by_name,
          createdAt: toIso(row.created_at),
        };
      }),
    };
  }

  async createInvitation(
    ctx: TenantRequestContext,
    dto: CreateTenantInvitationDto,
    actor: PublicUser,
    meta: RequestMeta,
  ) {
    const customPermissions = this.resolveRequestedCustomPermissions(dto.role, dto.permissions, dto.customPermissions);
    this.assertCanAssignRoleAndPermissions(ctx, dto.role, customPermissions);

    const maxUses = dto.maxUses === undefined ? 10 : dto.maxUses;
    const expiresInHours = dto.expiresInHours ?? 72;
    const expiresAt = new Date(Date.now() + expiresInHours * 3600_000).toISOString();
    const rawToken = randomToken(24);
    const tokenHash = sha256Hex(rawToken);
    const id = createId("inv");

    await this.db.query(
      `INSERT INTO tenant_invitations
       (id, tenant_id, invite_type, token_hash, role, custom_permissions, max_uses, expires_at, created_by_user_id)
       VALUES ($1, $2, 'link', $3, $4, $5::jsonb, $6, $7, $8)`,
      [
        id,
        ctx.tenantId,
        tokenHash,
        dto.role,
        customPermissions ? JSON.stringify(customPermissions) : null,
        maxUses,
        expiresAt,
        actor.id,
      ],
    );

    await this.audit.record({
      eventType: "tenant.invitation.created",
      tenantId: ctx.tenantId,
      actorUserId: actor.id,
      meta,
      detail: { invitationId: id, role: dto.role, maxUses, expiresInHours },
    });

    return {
      id,
      token: rawToken,
      joinPath: `/join?token=${rawToken}`,
      role: dto.role,
      permissions: resolveEffectivePermissions(dto.role, customPermissions),
      maxUses,
      expiresAt,
    };
  }

  async revokeInvitation(
    ctx: TenantRequestContext,
    invitationId: string,
    actor: PublicUser,
    meta: RequestMeta,
  ) {
    const res = await this.db.query(
      `UPDATE tenant_invitations
       SET revoked_at = now()
       WHERE id = $1 AND tenant_id = $2 AND revoked_at IS NULL
       RETURNING id`,
      [invitationId, ctx.tenantId],
    );
    if (!res.rowCount) throw new NotFoundException("邀请记录不存在或已撤销");
    await this.audit.record({
      eventType: "tenant.invitation.revoked",
      tenantId: ctx.tenantId,
      actorUserId: actor.id,
      meta,
      detail: { invitationId },
    });
    return { ok: true };
  }

  async previewInvitation(rawToken: string, userId: string) {
    const token = rawToken.trim();
    if (!token || token.length < 12) {
      throw new NotFoundException("邀请链接无效");
    }
    const tokenHash = sha256Hex(token);
    const res = await this.db.query<
      TenantInvitationRow & {
        tenant_name: string;
        tenant_type: "personal" | "team";
        tenant_disabled: boolean;
        inviter_name: string | null;
      }
    >(
      `SELECT i.*, t.name AS tenant_name, t.type AS tenant_type, t.disabled AS tenant_disabled,
              u.display_name AS inviter_name
       FROM tenant_invitations i
       JOIN tenants t ON t.id = i.tenant_id
       LEFT JOIN users u ON u.id = i.created_by_user_id
       WHERE i.token_hash = $1 AND i.invite_type = 'link'
       LIMIT 1`,
      [tokenHash],
    );
    if (!res.rowCount) throw new NotFoundException("邀请链接不存在或已失效");
    const row = res.rows[0];
    if (row.revoked_at) throw new BadRequestException("该邀请链接已被管理员撤销");
    if (row.tenant_disabled) throw new BadRequestException("目标工作空间已停用");
    if (new Date(row.expires_at).getTime() <= Date.now()) throw new BadRequestException("该邀请链接已过期");
    if (row.max_uses > 0 && row.used_count >= row.max_uses) {
      throw new BadRequestException("该邀请链接已达到最大使用次数");
    }

    const memberRes = await this.db.query<{ role: TenantRole; status: string }>(
      "SELECT role, status FROM tenant_members WHERE tenant_id = $1 AND user_id = $2",
      [row.tenant_id, userId],
    );
    const customPermissions = sanitizeCustomPermissions(row.custom_permissions);
    return {
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
      tenantType: row.tenant_type,
      inviterName: row.inviter_name,
      role: row.role,
      permissions: resolveEffectivePermissions(row.role, customPermissions),
      expiresAt: toIso(row.expires_at),
      alreadyMember: memberRes.rows[0]?.status === "active",
      currentRole: memberRes.rows[0]?.status === "active" ? memberRes.rows[0].role : null,
    };
  }

  async acceptInvitation(
    rawToken: string,
    user: PublicUser,
    sessionId: string,
    meta: RequestMeta,
  ) {
    const token = rawToken.trim();
    if (!token || token.length < 12) {
      throw new NotFoundException("邀请链接无效");
    }
    const tokenHash = sha256Hex(token);

    const outcome = await this.db.transaction(async (client) => {
      const res = await client.query<
        TenantInvitationRow & { tenant_name: string; tenant_disabled: boolean }
      >(
        `SELECT i.*, t.name AS tenant_name, t.disabled AS tenant_disabled
         FROM tenant_invitations i
         JOIN tenants t ON t.id = i.tenant_id
         WHERE i.token_hash = $1 AND i.invite_type = 'link'
         FOR UPDATE OF i`,
        [tokenHash],
      );
      if (!res.rowCount) throw new NotFoundException("邀请链接不存在或已失效");
      const invite = res.rows[0];
      if (invite.revoked_at) throw new BadRequestException("该邀请链接已被管理员撤销");
      if (invite.tenant_disabled) throw new BadRequestException("目标工作空间已停用");
      if (new Date(invite.expires_at).getTime() <= Date.now()) {
        throw new BadRequestException("该邀请链接已过期");
      }

      const existing = await client.query<TenantMemberRow>(
        "SELECT * FROM tenant_members WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE",
        [invite.tenant_id, user.id],
      );
      if (existing.rowCount && existing.rows[0].status === "active") {
        await client.query(
          "UPDATE user_sessions SET active_tenant_id = $2 WHERE id = $1",
          [sessionId, invite.tenant_id],
        );
        return {
          tenantId: invite.tenant_id,
          tenantName: invite.tenant_name,
          role: existing.rows[0].role,
          alreadyMember: true,
        };
      }

      if (invite.max_uses > 0 && invite.used_count >= invite.max_uses) {
        throw new BadRequestException("该邀请链接已达到最大使用次数");
      }

      const customPermissions = sanitizeCustomPermissions(invite.custom_permissions);
      if (existing.rowCount) {
        await client.query(
          `UPDATE tenant_members
           SET role = $2, custom_permissions = $3::jsonb, status = 'active', invited_by_user_id = $4, updated_at = now()
           WHERE id = $1`,
          [existing.rows[0].id, invite.role, customPermissions ? JSON.stringify(customPermissions) : null, invite.created_by_user_id],
        );
      } else {
        await client.query(
          `INSERT INTO tenant_members
           (id, tenant_id, user_id, role, custom_permissions, status, invited_by_user_id)
           VALUES ($1, $2, $3, $4, $5::jsonb, 'active', $6)`,
          [
            createId("tmb"),
            invite.tenant_id,
            user.id,
            invite.role,
            customPermissions ? JSON.stringify(customPermissions) : null,
            invite.created_by_user_id,
          ],
        );
      }

      await client.query(
        "UPDATE tenant_invitations SET used_count = used_count + 1 WHERE id = $1",
        [invite.id],
      );
      await client.query(
        "UPDATE user_sessions SET active_tenant_id = $2 WHERE id = $1",
        [sessionId, invite.tenant_id],
      );

      return {
        tenantId: invite.tenant_id,
        tenantName: invite.tenant_name,
        role: invite.role,
        alreadyMember: false,
      };
    });

    if (!outcome.alreadyMember) {
      await this.audit.record({
        eventType: "tenant.invitation.accepted",
        tenantId: outcome.tenantId,
        userId: user.id,
        employeeNo: user.employeeNo,
        actorUserId: user.id,
        meta,
        detail: { tenantName: outcome.tenantName, role: outcome.role },
      });
    }

    return outcome;
  }

  async listTenantAuditLogs(tenantId: string, limit = 80) {
    return this.audit.list(limit, undefined, tenantId);
  }

  // ==================== PERMISSION GUARDRAILS ====================

  private resolveRequestedCustomPermissions(
    role: Exclude<TenantRole, "owner">,
    permissions?: TenantPermission[],
    customPermissions?: CustomPermissionsPatch | null,
  ): CustomPermissionsPatch | null {
    if (Array.isArray(permissions)) {
      return buildCustomPermissionsFromTarget(role, permissions);
    }
    return sanitizeCustomPermissions(customPermissions);
  }

  private assertCanAssignRoleAndPermissions(
    actorCtx: TenantRequestContext,
    targetRole: Exclude<TenantRole, "owner">,
    customPermissions: CustomPermissionsPatch | null,
  ) {
    if (targetRole === "admin" && actorCtx.membership.role !== "owner") {
      throw new ForbiddenException("仅空间所有者可以授予或调整管理员角色");
    }
    const actorPermSet = new Set<TenantPermission>(actorCtx.permissions);
    const effective = resolveEffectivePermissions(targetRole, customPermissions);
    for (const perm of effective) {
      if (!actorPermSet.has(perm)) {
        throw new ForbiddenException(`您无法授予超出自身权限范围的权限项：${perm}`);
      }
    }
  }
}
