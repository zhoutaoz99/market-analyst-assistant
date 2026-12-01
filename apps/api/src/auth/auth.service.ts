import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import { SettingsService } from "../settings/settings.service";
import { TenantsService } from "../tenants/tenants.service";
import { AuthAuditService } from "./auth.audit.service";
import {
  hashPassword,
  randomToken,
  sealAuthSecret,
  sha256Hex,
  unsealAuthSecret,
  verifyPassword,
} from "./auth.crypto";
import { ChangeOwnPasswordDto, SetupAdminDto } from "./auth.dto";
import {
  AuthenticatedSession,
  AuthSource,
  normalizeEmployeeNo,
  normalizeUsername,
  PublicUser,
  RequestMeta,
  toPublicUser,
  UserRow,
} from "./auth.types";

const SETUP_ADVISORY_LOCK_ID = 72839104;
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const EMPLOYEE_NO_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,63}$/;

interface SessionJoinedRow extends UserRow {
  session_id: string;
  session_auth_method: AuthSource;
  session_employee_no: string | null;
  session_oidc_sub: string | null;
  session_oidc_sid: string | null;
  session_active_tenant_id?: string | null;
  session_expires_at: Date | string;
  session_created_at: Date | string;
  session_last_seen_at: Date | string;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private dummyHashPromise?: Promise<string>;
  private lastCleanupAt = 0;

  constructor(
    private readonly db: PostgresService,
    private readonly settings: SettingsService,
    private readonly audit: AuthAuditService,
    @Optional() private readonly tenants?: TenantsService,
  ) {}

  async onModuleInit() {
    await this.bootstrapEnvAdminIfNeeded();
    await this.cleanupExpiredRecords(true);
  }

  isForceLocalLoginEnabled(): boolean {
    const raw = process.env.AUTH_FORCE_LOCAL_LOGIN?.trim().toLowerCase();
    return raw === "true" || raw === "1" || raw === "yes";
  }

  async getPublicStatus() {
    const [countRes, oidc] = await Promise.all([
      this.db.query<{ count: number }>("SELECT count(*)::int AS count FROM users"),
      this.settings.get("oidc"),
    ]);
    const initialized = (countRes.rows[0]?.count ?? 0) > 0;
    const oidcReady = Boolean(
      oidc.enabled &&
        oidc.issuer &&
        oidc.clientId &&
        oidc.redirectUri &&
        (oidc.isPublic || oidc.clientSecret),
    );
    const forceLocal = this.isForceLocalLoginEnabled();
    const localLoginEnabled = forceLocal || !oidcReady || oidc.localLoginEnabled;

    return {
      initialized,
      localLoginEnabled,
      forceLocalLogin: forceLocal,
      oidc: {
        enabled: oidcReady,
        buttonLabel: oidc.buttonLabel || "使用 wec-work 统一认证登录",
        autoRedirect: Boolean(oidcReady && oidc.autoRedirect),
        allowJit: Boolean(oidc.allowJit),
      },
    };
  }

  async setupInitialAdmin(dto: SetupAdminDto, meta: RequestMeta) {
    const username = normalizeUsername(dto.username);
    if (!USERNAME_PATTERN.test(username)) {
      throw new BadRequestException("用户名仅支持 2-64 位字母、数字、点、下划线或短横线，且须以字母或数字开头");
    }
    const displayName = dto.displayName.trim();
    if (!displayName) {
      throw new BadRequestException("请输入显示名称");
    }
    const employeeNo = normalizeEmployeeNo(dto.employeeNo);
    if (employeeNo && !EMPLOYEE_NO_PATTERN.test(employeeNo)) {
      throw new BadRequestException("OA 工号仅支持字母、数字、点、下划线或短横线");
    }
    const email = dto.email?.trim() || null;
    const passwordHash = await hashPassword(dto.password);

    const created = await this.db.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock($1)", [SETUP_ADVISORY_LOCK_ID]);
      const countRes = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM users");
      if ((countRes.rows[0]?.count ?? 0) > 0) {
        throw new ConflictException("系统已完成初始化，请直接登录");
      }
      const id = createId("usr");
      const insertRes = await client.query<UserRow>(
        `INSERT INTO users
         (id, username, employee_no, display_name, email, role, is_platform_admin, disabled, password_hash, auth_source, last_login_at)
         VALUES ($1, $2, $3, $4, $5, 'admin', TRUE, FALSE, $6, 'local', now())
         RETURNING *`,
        [id, username, employeeNo, displayName, email, passwordHash],
      );
      return insertRes.rows[0];
    });

    const user = toPublicUser(created);
    const ensured = this.tenants
      ? await this.tenants.ensurePersonalTenantAndRedeemInvitations(user, meta)
      : null;
    const session = await this.createSession({
      user,
      authMethod: "local",
      activeTenantId: ensured?.activeTenantId ?? user.defaultTenantId,
      meta,
    });
    await this.audit.record({
      eventType: "setup.admin_created",
      userId: user.id,
      employeeNo: user.employeeNo,
      actorUserId: user.id,
      meta,
      detail: { username: user.username },
    });
    return { user, session };
  }

  async loginLocal(identifier: string, password: string, meta: RequestMeta) {
    const status = await this.getPublicStatus();
    if (!status.initialized) {
      throw new ForbiddenException("系统尚未初始化管理员账号，请先完成初始化");
    }
    if (!status.localLoginEnabled) {
      throw new ForbiddenException("管理员已关闭本地密码登录，请使用 wec-work 统一认证登录");
    }

    const trimmed = identifier.trim();
    const lowered = trimmed.toLowerCase();
    const uppered = trimmed.toUpperCase();
    const result = await this.db.query<UserRow>(
      `SELECT * FROM users
       WHERE username = $1 OR employee_no = $2
       ORDER BY CASE WHEN username = $1 THEN 0 ELSE 1 END
       LIMIT 1`,
      [lowered, uppered],
    );

    if (!result.rowCount) {
      await verifyPassword(password, await this.getDummyPasswordHash());
      await this.audit.record({
        eventType: "login.local.failed",
        meta,
        detail: { reason: "user_not_found", identifier: lowered.slice(0, 64) },
      });
      throw new UnauthorizedException("用户名、工号或密码错误");
    }

    const row = result.rows[0];
    if (row.disabled) {
      await this.audit.record({
        eventType: "login.local.failed",
        userId: row.id,
        employeeNo: row.employee_no,
        meta,
        detail: { reason: "user_disabled" },
      });
      throw new ForbiddenException("账号已停用，请联系管理员");
    }

    if (!row.password_hash) {
      await this.audit.record({
        eventType: "login.local.failed",
        userId: row.id,
        employeeNo: row.employee_no,
        meta,
        detail: { reason: "no_local_password" },
      });
      throw new UnauthorizedException("该账号未设置本地密码，请使用 wec-work 统一认证登录");
    }

    const passwordOk = await verifyPassword(password, row.password_hash);
    if (!passwordOk) {
      await this.audit.record({
        eventType: "login.local.failed",
        userId: row.id,
        employeeNo: row.employee_no,
        meta,
        detail: { reason: "invalid_password" },
      });
      throw new UnauthorizedException("用户名、工号或密码错误");
    }

    const updated = await this.db.query<UserRow>(
      "UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = $1 RETURNING *",
      [row.id],
    );
    const user = toPublicUser(updated.rows[0] ?? row);
    const ensured = this.tenants
      ? await this.tenants.ensurePersonalTenantAndRedeemInvitations(user, meta)
      : null;
    const session = await this.createSession({
      user,
      authMethod: "local",
      activeTenantId: ensured?.activeTenantId ?? user.defaultTenantId,
      meta,
    });
    await this.audit.record({
      eventType: "login.local.success",
      tenantId: ensured?.activeTenantId ?? null,
      userId: user.id,
      employeeNo: user.employeeNo,
      meta,
      detail: { role: user.role },
    });
    return { user, session };
  }

  async createSession(params: {
    user: PublicUser;
    authMethod: AuthSource;
    oidcSub?: string | null;
    oidcSid?: string | null;
    idToken?: string | null;
    activeTenantId?: string | null;
    meta?: RequestMeta;
  }) {
    const oidc = await this.settings.get("oidc");
    const ttlHours = Math.min(24, Math.max(1, oidc.sessionTtlHours || 8));
    const ttlSeconds = ttlHours * 3600;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const sessionId = createId("ses");
    const rawToken = randomToken(32);
    const tokenHash = sha256Hex(rawToken);
    const idTokenEnc = params.idToken ? sealAuthSecret(params.idToken) : null;

    await this.db.query(
      `INSERT INTO user_sessions
       (id, token_hash, user_id, auth_method, employee_no, oidc_sub, oidc_sid, id_token_enc, active_tenant_id, expires_at, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        sessionId,
        tokenHash,
        params.user.id,
        params.authMethod,
        params.user.employeeNo,
        params.oidcSub ?? null,
        params.oidcSid ?? null,
        idTokenEnc,
        params.activeTenantId ?? params.user.defaultTenantId ?? null,
        expiresAt.toISOString(),
        params.meta?.ipAddress ?? null,
        params.meta?.userAgent ?? null,
      ],
    );

    void this.cleanupExpiredRecords(false);

    return {
      sessionId,
      token: rawToken,
      ttlSeconds,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async resolveSession(rawToken: string | undefined): Promise<AuthenticatedSession | null> {
    if (!rawToken || rawToken.length < 16) return null;
    const tokenHash = sha256Hex(rawToken);
    const result = await this.db.query<SessionJoinedRow>(
      `SELECT u.*,
              s.id AS session_id,
              s.auth_method AS session_auth_method,
              s.employee_no AS session_employee_no,
              s.oidc_sub AS session_oidc_sub,
              s.oidc_sid AS session_oidc_sid,
              s.active_tenant_id AS session_active_tenant_id,
              s.expires_at AS session_expires_at,
              s.created_at AS session_created_at,
              s.last_seen_at AS session_last_seen_at
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND s.expires_at > now()
       LIMIT 1`,
      [tokenHash],
    );
    if (!result.rowCount) return null;
    const row = result.rows[0];
    if (row.disabled) {
      await this.db.query(
        "UPDATE user_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL",
        [row.session_id],
      );
      return null;
    }

    const lastSeenMs = new Date(row.session_last_seen_at).getTime();
    if (!Number.isFinite(lastSeenMs) || Date.now() - lastSeenMs > 60_000) {
      void this.db
        .query("UPDATE user_sessions SET last_seen_at = now() WHERE id = $1", [row.session_id])
        .catch(() => undefined);
    }

    return {
      sessionId: row.session_id,
      user: toPublicUser(row),
      authMethod: row.session_auth_method === "wec_work" ? "wec_work" : "local",
      employeeNo: row.session_employee_no ?? row.employee_no ?? null,
      oidcSub: row.session_oidc_sub ?? row.oidc_sub ?? null,
      oidcSid: row.session_oidc_sid ?? null,
      activeTenantId: row.session_active_tenant_id ?? row.default_tenant_id ?? null,
      expiresAt:
        row.session_expires_at instanceof Date
          ? row.session_expires_at.toISOString()
          : String(row.session_expires_at),
      createdAt:
        row.session_created_at instanceof Date
          ? row.session_created_at.toISOString()
          : String(row.session_created_at),
    };
  }

  async revokeSessionByToken(rawToken: string | undefined): Promise<{
    sessionId: string;
    userId: string;
    employeeNo: string | null;
    oidcSub: string | null;
    authMethod: AuthSource;
    idTokenHint: string | null;
  } | null> {
    if (!rawToken) return null;
    const tokenHash = sha256Hex(rawToken);
    const result = await this.db.query<{
      id: string;
      user_id: string;
      employee_no: string | null;
      oidc_sub: string | null;
      auth_method: AuthSource;
      id_token_enc: string | null;
    }>(
      `UPDATE user_sessions
       SET revoked_at = now()
       WHERE token_hash = $1 AND revoked_at IS NULL
       RETURNING id, user_id, employee_no, oidc_sub, auth_method, id_token_enc`,
      [tokenHash],
    );
    if (!result.rowCount) return null;
    const row = result.rows[0];
    let idTokenHint: string | null = null;
    if (row.id_token_enc) {
      try {
        idTokenHint = unsealAuthSecret(row.id_token_enc);
      } catch {
        idTokenHint = null;
      }
    }
    return {
      sessionId: row.id,
      userId: row.user_id,
      employeeNo: row.employee_no,
      oidcSub: row.oidc_sub,
      authMethod: row.auth_method === "wec_work" ? "wec_work" : "local",
      idTokenHint,
    };
  }

  async revokeAllUserSessions(userId: string, exceptSessionId?: string): Promise<number> {
    const result = exceptSessionId
      ? await this.db.query(
          `UPDATE user_sessions SET revoked_at = now()
           WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
          [userId, exceptSessionId],
        )
      : await this.db.query(
          `UPDATE user_sessions SET revoked_at = now()
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [userId],
        );
    return result.rowCount ?? 0;
  }

  async changeOwnPassword(
    userId: string,
    dto: ChangeOwnPasswordDto,
    currentSessionId: string,
    meta: RequestMeta,
  ) {
    const result = await this.db.query<UserRow>("SELECT * FROM users WHERE id = $1", [userId]);
    if (!result.rowCount) {
      throw new UnauthorizedException("用户不存在");
    }
    const row = result.rows[0];
    if (row.password_hash) {
      if (!dto.currentPassword) {
        throw new BadRequestException("请输入当前密码");
      }
      const ok = await verifyPassword(dto.currentPassword, row.password_hash);
      if (!ok) {
        throw new BadRequestException("当前密码不正确");
      }
    }
    const nextHash = await hashPassword(dto.newPassword);
    await this.db.query(
      "UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1",
      [userId, nextHash],
    );
    const revoked = await this.revokeAllUserSessions(userId, currentSessionId);
    await this.audit.record({
      eventType: "user.password_changed",
      userId,
      employeeNo: row.employee_no,
      actorUserId: userId,
      meta,
      detail: { revokedOtherSessions: revoked },
    });
    return { ok: true, revokedOtherSessions: revoked };
  }

  private async getDummyPasswordHash(): Promise<string> {
    if (!this.dummyHashPromise) {
      this.dummyHashPromise = hashPassword("market-analyst-dummy-password-placeholder");
    }
    return this.dummyHashPromise;
  }

  private async bootstrapEnvAdminIfNeeded() {
    const rawUsername = process.env.ADMIN_USERNAME?.trim();
    const rawPassword = process.env.ADMIN_PASSWORD?.trim();
    if (!rawUsername || !rawPassword) return;
    const username = normalizeUsername(rawUsername);
    if (!USERNAME_PATTERN.test(username) || rawPassword.length < 8) {
      this.logger.warn(
        "Skipping ADMIN_USERNAME bootstrap: username must match [a-z0-9][a-z0-9._-]{1,63} and ADMIN_PASSWORD must be >= 8 chars",
      );
      return;
    }
    const displayName = process.env.ADMIN_DISPLAY_NAME?.trim() || "系统管理员";
    const employeeNo = normalizeEmployeeNo(process.env.ADMIN_EMPLOYEE_NO);
    const passwordHash = await hashPassword(rawPassword);

    const created = await this.db.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock($1)", [SETUP_ADVISORY_LOCK_ID]);
      const countRes = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM users");
      if ((countRes.rows[0]?.count ?? 0) > 0) return null;
      const id = createId("usr");
      const res = await client.query<UserRow>(
        `INSERT INTO users
         (id, username, employee_no, display_name, role, is_platform_admin, disabled, password_hash, auth_source)
         VALUES ($1, $2, $3, $4, 'admin', TRUE, FALSE, $5, 'local')
         RETURNING *`,
        [id, username, employeeNo, displayName, passwordHash],
      );
      return res.rows[0];
    });

    if (created) {
      if (this.tenants) {
        await this.tenants.ensurePersonalTenantAndRedeemInvitations(toPublicUser(created));
      }
      this.logger.log(`Bootstrapped initial admin user "${created.username}" from environment`);
      await this.audit.record({
        eventType: "setup.admin_bootstrapped",
        userId: created.id,
        employeeNo: created.employee_no,
        detail: { username: created.username },
      });
    }
  }

  private async cleanupExpiredRecords(force: boolean) {
    const now = Date.now();
    if (!force && now - this.lastCleanupAt < 3600_000) return;
    this.lastCleanupAt = now;
    try {
      await this.db.query(
        "DELETE FROM oidc_auth_states WHERE expires_at < now() - interval '1 day'",
      );
      await this.db.query(
        "DELETE FROM user_sessions WHERE expires_at < now() - interval '30 days' OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days')",
      );
    } catch (error) {
      this.logger.warn(`Expired auth record cleanup skipped: ${String(error)}`);
    }
  }
}
