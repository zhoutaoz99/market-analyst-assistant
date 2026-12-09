import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import { AuthAuditService } from "./auth.audit.service";
import { hashPassword } from "./auth.crypto";
import { CreateUserDto, UpdateUserDto } from "./auth.dto";
import { AuthService } from "./auth.service";
import {
  normalizeEmployeeNo,
  normalizeUsername,
  RequestMeta,
  SYSTEM_ADMIN_USERNAME,
  toPublicUser,
  UserRole,
  UserRow,
} from "./auth.types";

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const EMPLOYEE_NO_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,63}$/;

@Injectable()
export class UsersService {
  constructor(
    private readonly db: PostgresService,
    private readonly auth: AuthService,
    private readonly audit: AuthAuditService,
  ) {}

  async listUsers(filters: { search?: string; role?: string; status?: string }) {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.search?.trim()) {
      params.push(`%${filters.search.trim()}%`);
      const p = `$${params.length}`;
      conditions.push(
        `(u.username ILIKE ${p} OR u.display_name ILIKE ${p} OR COALESCE(u.employee_no, '') ILIKE ${p} OR COALESCE(u.department, '') ILIKE ${p} OR COALESCE(u.email, '') ILIKE ${p})`,
      );
    }
    if (filters.role === "admin" || filters.role === "user") {
      params.push(filters.role);
      conditions.push(`u.role = $${params.length}`);
    }
    if (filters.status === "active") {
      conditions.push("u.disabled = FALSE");
    } else if (filters.status === "disabled") {
      conditions.push("u.disabled = TRUE");
    }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const [listRes, statsRes] = await Promise.all([
      this.db.query<
        UserRow & {
          active_session_count: number;
          personal_active_token_count: number;
          accessible_active_token_count: number;
          personal_source_count: number;
          accessible_source_count: number;
          accessible_alert_source_count: number;
        }
      >(
        `SELECT u.*,
                (SELECT count(*)::int FROM user_sessions s
                 WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()) AS active_session_count,
                (SELECT count(*)::int
                 FROM service_tokens st
                 JOIN tenants t ON t.id = st.tenant_id
                 WHERE t.owner_user_id = u.id
                   AND t.type = 'personal'
                   AND st.revoked_at IS NULL
                   AND (st.expires_at IS NULL OR st.expires_at > now())) AS personal_active_token_count,
                (SELECT count(DISTINCT st.id)::int
                 FROM service_tokens st
                 JOIN tenant_members tm ON tm.tenant_id = st.tenant_id AND tm.user_id = u.id AND tm.status = 'active'
                 WHERE st.revoked_at IS NULL
                   AND (st.expires_at IS NULL OR st.expires_at > now())) AS accessible_active_token_count,
                (SELECT count(*)::int
                 FROM tenant_sources ts
                 JOIN tenants t ON t.id = ts.tenant_id
                 WHERE t.owner_user_id = u.id
                   AND t.type = 'personal') AS personal_source_count,
                (SELECT count(DISTINCT ts.id)::int
                 FROM tenant_sources ts
                 JOIN tenant_members tm ON tm.tenant_id = ts.tenant_id AND tm.user_id = u.id AND tm.status = 'active') AS accessible_source_count,
                (SELECT count(DISTINCT ts.id)::int
                 FROM tenant_sources ts
                 JOIN tenant_members tm ON tm.tenant_id = ts.tenant_id AND tm.user_id = u.id AND tm.status = 'active'
                 JOIN sources src ON src.id = ts.source_id
                 LEFT JOIN LATERAL (
                   SELECT provider, status, sync_active_at
                   FROM source_provider_bindings b0
                   WHERE b0.source_id = src.id AND b0.enabled
                   ORDER BY b0.priority LIMIT 1
                 ) b ON true
                 WHERE ts.enabled
                   AND b.status IN ('degraded', 'auth_required', 'rate_limited')
                   AND NOT (
                     b.provider = 'mcp'
                     AND src.enabled
                     AND b.sync_active_at IS NOT NULL
                     AND b.sync_active_at > now() - interval '30 minutes'
                   )) AS accessible_alert_source_count
         FROM users u
         ${where}
         ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, u.created_at ASC`,
        params,
      ),
      this.db.query<{
        total: number;
        admins: number;
        with_employee_no: number;
        disabled: number;
      }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE role = 'admin')::int AS admins,
                count(*) FILTER (WHERE employee_no IS NOT NULL)::int AS with_employee_no,
                count(*) FILTER (WHERE disabled = TRUE)::int AS disabled
         FROM users`,
      ),
    ]);

    const statsRow = statsRes.rows[0] ?? {
      total: 0,
      admins: 0,
      with_employee_no: 0,
      disabled: 0,
    };

    return {
      items: listRes.rows.map((row) => ({
        ...toPublicUser(row),
        activeSessionCount: row.active_session_count ?? 0,
        personalActiveTokenCount: row.personal_active_token_count ?? 0,
        activeTokenCount: row.accessible_active_token_count ?? 0,
        personalSourceCount: row.personal_source_count ?? 0,
        sourceCount: row.accessible_source_count ?? 0,
        alertSourceCount: row.accessible_alert_source_count ?? 0,
      })),
      stats: {
        total: statsRow.total,
        admins: statsRow.admins,
        withEmployeeNo: statsRow.with_employee_no,
        disabled: statsRow.disabled,
      },
    };
  }

  async createUser(dto: CreateUserDto, actorUserId: string, meta: RequestMeta) {
    const username = normalizeUsername(dto.username);
    if (!USERNAME_PATTERN.test(username)) {
      throw new BadRequestException("用户名仅支持 2-64 位字母、数字、点、下划线或短横线，且须以字母或数字开头");
    }
    if (username === SYSTEM_ADMIN_USERNAME) {
      throw new BadRequestException("用户名 admin 为系统唯一内置管理员账号，不能手动创建");
    }
    const displayName = dto.displayName.trim();
    if (!displayName) {
      throw new BadRequestException("请输入显示名称");
    }
    const employeeNo = normalizeEmployeeNo(dto.employeeNo);
    if (employeeNo && !EMPLOYEE_NO_PATTERN.test(employeeNo)) {
      throw new BadRequestException("OA 工号仅支持字母、数字、点、下划线或短横线");
    }
    const rawPassword = dto.password?.trim() || "";
    if (rawPassword && rawPassword.length < 8) {
      throw new BadRequestException("本地密码至少需要 8 位字符（留空则创建仅支持 SSO 登录的预置账号）");
    }
    const passwordHash = rawPassword ? await hashPassword(rawPassword) : null;
    const role: UserRole = dto.role === "admin" ? "admin" : "user";
    const authSource = passwordHash ? "local" : "wec_work";
    const id = createId("usr");

    let created: UserRow;
    try {
      const res = await this.db.query<UserRow>(
        `INSERT INTO users
         (id, username, employee_no, display_name, email, department, role, is_platform_admin, disabled, password_hash, auth_source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, $9, $10)
         RETURNING *`,
        [
          id,
          username,
          employeeNo,
          displayName,
          dto.email?.trim() || null,
          dto.department?.trim() || null,
          role,
          role === "admin",
          passwordHash,
          authSource,
        ],
      );
      created = res.rows[0];
    } catch (error) {
      throw mapPgUniqueError(error);
    }

    const user = toPublicUser(created);
    await this.audit.record({
      eventType: "user.created",
      userId: user.id,
      employeeNo: user.employeeNo,
      actorUserId,
      meta,
      detail: { username: user.username, role: user.role, hasPassword: user.hasPassword },
    });
    return { ...user, activeSessionCount: 0 };
  }

  async updateUser(id: string, dto: UpdateUserDto, actorUserId: string, meta: RequestMeta) {
    const existingRes = await this.db.query<UserRow>("SELECT * FROM users WHERE id = $1", [id]);
    if (!existingRes.rowCount) {
      throw new NotFoundException("用户不存在");
    }
    const existing = existingRes.rows[0];

    const nextDisplayName = dto.displayName !== undefined ? dto.displayName.trim() : existing.display_name;
    if (!nextDisplayName) throw new BadRequestException("显示名称不能为空");

    const nextEmployeeNo =
      dto.employeeNo !== undefined ? normalizeEmployeeNo(dto.employeeNo) : existing.employee_no;
    if (nextEmployeeNo && !EMPLOYEE_NO_PATTERN.test(nextEmployeeNo)) {
      throw new BadRequestException("OA 工号仅支持字母、数字、点、下划线或短横线");
    }
    if (
      existing.username === SYSTEM_ADMIN_USERNAME &&
      dto.employeeNo !== undefined &&
      nextEmployeeNo !== null
    ) {
      throw new BadRequestException("内置系统管理员账号 admin 不绑定 OA 工号");
    }

    const nextEmail = dto.email !== undefined ? dto.email.trim() || null : existing.email;
    const nextDepartment = dto.department !== undefined ? dto.department.trim() || null : existing.department;
    const nextRole: UserRole = dto.role !== undefined ? dto.role : existing.role;
    const nextDisabled = dto.disabled !== undefined ? Boolean(dto.disabled) : existing.disabled;

    if (id === actorUserId && nextDisabled) {
      throw new BadRequestException("不能停用当前正在使用的管理员账号");
    }

    const losingAdminCapacity =
      existing.role === "admin" && !existing.disabled && (nextRole !== "admin" || nextDisabled);
    if (losingAdminCapacity) {
      const activeAdmins = await this.countActiveAdmins();
      if (activeAdmins <= 1) {
        throw new BadRequestException("系统至少需要保留一名启用状态的管理员");
      }
    }

    if (existing.username === SYSTEM_ADMIN_USERNAME && nextRole !== "admin") {
      throw new BadRequestException("内置系统管理员账号 admin 不能降级为普通成员");
    }

    let updated: UserRow;
    try {
      const res = await this.db.query<UserRow>(
        `UPDATE users
         SET display_name = $2,
             employee_no = $3,
             email = $4,
             department = $5,
             role = $6,
             is_platform_admin = $7,
             disabled = $8,
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [id, nextDisplayName, nextEmployeeNo, nextEmail, nextDepartment, nextRole, nextRole === "admin", nextDisabled],
      );
      updated = res.rows[0];
    } catch (error) {
      throw mapPgUniqueError(error);
    }

    let revokedSessions = 0;
    if (nextDisabled && !existing.disabled) {
      revokedSessions = await this.auth.revokeAllUserSessions(id);
    }

    const user = toPublicUser(updated);
    await this.audit.record({
      eventType: "user.updated",
      userId: user.id,
      employeeNo: user.employeeNo,
      actorUserId,
      meta,
      detail: {
        roleChanged: existing.role !== nextRole ? `${existing.role}->${nextRole}` : undefined,
        disabledChanged: existing.disabled !== nextDisabled ? nextDisabled : undefined,
        revokedSessions: revokedSessions || undefined,
      },
    });
    return user;
  }

  async resetPassword(id: string, newPassword: string, actorUserId: string, meta: RequestMeta) {
    const existingRes = await this.db.query<UserRow>("SELECT * FROM users WHERE id = $1", [id]);
    if (!existingRes.rowCount) {
      throw new NotFoundException("用户不存在");
    }
    const existing = existingRes.rows[0];
    const hash = await hashPassword(newPassword);
    await this.db.query(
      "UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1",
      [id, hash],
    );
    const revokedSessions = await this.auth.revokeAllUserSessions(id);
    await this.audit.record({
      eventType: "user.password_reset",
      userId: id,
      employeeNo: existing.employee_no,
      actorUserId,
      meta,
      detail: { revokedSessions },
    });
    return { ok: true, revokedSessions };
  }

  async revokeSessions(id: string, actorUserId: string, meta: RequestMeta) {
    const existingRes = await this.db.query<UserRow>("SELECT * FROM users WHERE id = $1", [id]);
    if (!existingRes.rowCount) {
      throw new NotFoundException("用户不存在");
    }
    const revokedSessions = await this.auth.revokeAllUserSessions(id);
    await this.audit.record({
      eventType: "user.sessions_revoked",
      userId: id,
      employeeNo: existingRes.rows[0].employee_no,
      actorUserId,
      meta,
      detail: { revokedSessions },
    });
    return { ok: true, revokedSessions };
  }

  async deleteUser(id: string, actorUserId: string, meta: RequestMeta) {
    if (id === actorUserId) {
      throw new BadRequestException("不能删除当前正在登录的账号");
    }
    const existingRes = await this.db.query<UserRow>("SELECT * FROM users WHERE id = $1", [id]);
    if (!existingRes.rowCount) {
      throw new NotFoundException("用户不存在");
    }
    const existing = existingRes.rows[0];
    if (existing.username === SYSTEM_ADMIN_USERNAME) {
      throw new BadRequestException("内置系统管理员账号 admin 不能删除");
    }
    if (existing.role === "admin" && !existing.disabled) {
      const activeAdmins = await this.countActiveAdmins();
      if (activeAdmins <= 1) {
        throw new BadRequestException("系统至少需要保留一名启用状态的管理员");
      }
    }
    const ownedTeamTenants = await this.db.query<{ id: string; name: string }>(
      "SELECT id, name FROM tenants WHERE owner_user_id = $1 AND type = 'team' LIMIT 1",
      [id],
    );
    if (ownedTeamTenants.rowCount) {
      throw new BadRequestException(
        `该用户仍是团队空间「${ownedTeamTenants.rows[0].name}」的所有者，请先转让该空间所有权或停用该账号`,
      );
    }
    await this.db.query("DELETE FROM tenants WHERE owner_user_id = $1 AND type = 'personal'", [id]);
    await this.db.query("DELETE FROM users WHERE id = $1", [id]);
    await this.audit.record({
      eventType: "user.deleted",
      userId: id,
      employeeNo: existing.employee_no,
      actorUserId,
      meta,
      detail: { username: existing.username, role: existing.role },
    });
    return { ok: true };
  }

  private async countActiveAdmins(): Promise<number> {
    const res = await this.db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND disabled = FALSE",
    );
    return res.rows[0]?.count ?? 0;
  }
}

function mapPgUniqueError(error: unknown): unknown {
  if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "23505") {
    const constraint = String((error as { constraint?: string }).constraint ?? "");
    if (constraint.includes("employee_no")) {
      return new ConflictException("该 OA 工号已绑定其他账号，请勿重复绑定");
    }
    if (constraint.includes("username")) {
      return new ConflictException("该用户名已存在，请更换其他用户名");
    }
    return new ConflictException("用户名或 OA 工号已存在");
  }
  return error;
}
