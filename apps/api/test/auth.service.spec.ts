import { BadRequestException, ConflictException, ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { AuthAuditService } from "../src/auth/auth.audit.service";
import { hashPassword, sanitizeReturnTo, verifyPassword } from "../src/auth/auth.crypto";
import { AuthService } from "../src/auth/auth.service";
import { UsersService } from "../src/auth/users.service";
import { PostgresService } from "../src/data/postgres.service";
import { SettingsService } from "../src/settings/settings.service";

function mockOidcSettings(overrides: Record<string, unknown> = {}) {
  return {
    enabled: false,
    issuer: "",
    clientId: "",
    clientSecret: "",
    isPublic: false,
    tokenEndpointAuthMethod: "client_secret_basic",
    redirectUri: "",
    postLogoutRedirectUri: "",
    scopes: "openid profile email employee",
    allowJit: true,
    requireEmployeeNo: true,
    adminEmployeeNos: [],
    localLoginEnabled: true,
    sessionTtlHours: 8,
    buttonLabel: "使用 wec-work 统一认证登录",
    autoRedirect: false,
    ...overrides,
  };
}

describe("AuthService & auth.crypto", () => {
  const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthAuditService;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.AUTH_FORCE_LOCAL_LOGIN;
  });

  it("hashes and verifies passwords with scrypt and rejects invalid inputs", async () => {
    const hash = await hashPassword("SuperSecret123!");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("SuperSecret123!", hash)).toBe(true);
    expect(await verifyPassword("WrongPassword!", hash)).toBe(false);
    expect(await verifyPassword("SuperSecret123!", "invalid-format")).toBe(false);
    expect(await verifyPassword("SuperSecret123!", null)).toBe(false);
  });

  it("sanitizes return_to paths to prevent open redirects", () => {
    expect(sanitizeReturnTo("/dashboard")).toBe("/dashboard");
    expect(sanitizeReturnTo("/articles?group=grp_1")).toBe("/articles?group=grp_1");
    expect(sanitizeReturnTo("//evil.example.com")).toBe("/dashboard");
    expect(sanitizeReturnTo("https://evil.example.com/phish")).toBe("/dashboard");
    expect(sanitizeReturnTo("/login?return_to=/settings")).toBe("/dashboard");
    expect(sanitizeReturnTo("/auth/callback?code=1")).toBe("/dashboard");
    expect(sanitizeReturnTo("/dashboard\r\nSet-Cookie: a=b")).toBe("/dashboard");
  });

  it("creates initial admin once and rejects duplicate setup", async () => {
    let userCount = 0;
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes("pg_advisory_xact_lock")) return { rowCount: 1, rows: [] };
      if (sql.includes("SELECT count(*)::int")) return { rowCount: 1, rows: [{ count: userCount }] };
      if (sql.includes("INSERT INTO users")) {
        userCount = 1;
        return {
          rowCount: 1,
          rows: [
            {
              id: "usr_admin",
              username: "admin",
              employee_no: "W00001",
              display_name: "系统管理员",
              email: "admin@example.com",
              department: null,
              department_id: null,
              leader: null,
              role: "admin",
              disabled: false,
              password_hash: "scrypt$...",
              oidc_sub: null,
              auth_source: "local",
              last_login_at: new Date(),
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: clientQuery })),
      query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }),
    } as unknown as PostgresService;
    const settings = {
      get: jest.fn().mockResolvedValue(mockOidcSettings()),
    } as unknown as SettingsService;

    const service = new AuthService(db, settings, audit);
    const first = await service.setupInitialAdmin(
      {
        username: "Admin",
        displayName: "系统管理员",
        employeeNo: "w00001",
        email: "admin@example.com",
        password: "Password123!",
      },
      { ipAddress: "127.0.0.1", userAgent: "jest" },
    );

    expect(first.user.username).toBe("admin");
    expect(first.user.employeeNo).toBe("W00001");
    expect(first.user.role).toBe("admin");
    expect(first.session.token.length).toBeGreaterThan(20);

    await expect(
      service.setupInitialAdmin(
        {
          username: "admin2",
          displayName: "Admin 2",
          password: "Password123!",
        },
        { ipAddress: "127.0.0.1", userAgent: "jest" },
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("rejects disabled users and honors AUTH_FORCE_LOCAL_LOGIN rollback", async () => {
    const pwdHash = await hashPassword("Password123!");
    const disabledUser = {
      id: "usr_1",
      username: "alice",
      employee_no: "W00100",
      display_name: "Alice",
      email: null,
      department: null,
      department_id: null,
      leader: null,
      role: "user",
      disabled: true,
      password_hash: pwdHash,
      oidc_sub: null,
      auth_source: "local",
      last_login_at: null,
      created_at: new Date(),
      updated_at: new Date(),
    };

    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("SELECT count(*)::int")) return { rowCount: 1, rows: [{ count: 1 }] };
        if (sql.includes("SELECT * FROM users")) return { rowCount: 1, rows: [disabledUser] };
        return { rowCount: 1, rows: [] };
      }),
    } as unknown as PostgresService;
    const settings = {
      get: jest.fn().mockResolvedValue(
        mockOidcSettings({
          enabled: true,
          issuer: "https://work.example.com/idp",
          clientId: "app_1",
          clientSecret: "sec_1",
          redirectUri: "https://app.example.com/auth/callback",
          localLoginEnabled: false,
        }),
      ),
    } as unknown as SettingsService;

    const service = new AuthService(db, settings, audit);

    // Local login disabled when OIDC is ready
    await expect(
      service.loginLocal("alice", "Password123!", { ipAddress: "127.0.0.1", userAgent: "jest" }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Emergency rollback enables local login again, still rejects disabled user
    process.env.AUTH_FORCE_LOCAL_LOGIN = "true";
    await expect(
      service.loginLocal("alice", "Password123!", { ipAddress: "127.0.0.1", userAgent: "jest" }),
    ).rejects.toThrow("账号已停用");

    // Active user with wrong password gets UnauthorizedException
    disabledUser.disabled = false;
    await expect(
      service.loginLocal("alice", "WrongPass!", { ipAddress: "127.0.0.1", userAgent: "jest" }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("revokes active session immediately if user was disabled", async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes("FROM user_sessions s")) {
        return {
          rowCount: 1,
          rows: [
            {
              id: "usr_2",
              username: "bob",
              employee_no: "W00200",
              display_name: "Bob",
              email: null,
              department: null,
              department_id: null,
              leader: null,
              role: "user",
              disabled: true,
              password_hash: null,
              oidc_sub: "u:2",
              auth_source: "wec_work",
              last_login_at: new Date(),
              created_at: new Date(),
              updated_at: new Date(),
              session_id: "ses_1",
              session_auth_method: "wec_work",
              session_employee_no: "W00200",
              session_oidc_sub: "u:2",
              session_oidc_sid: "sid_1",
              session_expires_at: new Date(Date.now() + 3600_000),
              session_created_at: new Date(),
              session_last_seen_at: new Date(),
            },
          ],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = { query } as unknown as PostgresService;
    const settings = { get: jest.fn().mockResolvedValue(mockOidcSettings()) } as unknown as SettingsService;
    const service = new AuthService(db, settings, audit);

    const session = await service.resolveSession("a-valid-length-session-token-value");
    expect(session).toBeNull();
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE user_sessions SET revoked_at = now()"),
      ["ses_1"],
    );
  });

  it("keeps built-in admin without employee_no on setup and protects unique admin account", async () => {
    let insertedParams: unknown[] = [];
    const clientQuery = jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("pg_advisory_xact_lock")) return { rowCount: 1, rows: [] };
      if (sql.includes("SELECT count(*)::int")) return { rowCount: 1, rows: [{ count: 0 }] };
      if (sql.includes("INSERT INTO users")) {
        insertedParams = params;
        return {
          rowCount: 1,
          rows: [
            {
              id: params[0],
              username: params[1],
              employee_no: params[2],
              display_name: params[3],
              email: params[4],
              department: null,
              department_id: null,
              leader: null,
              role: "admin",
              is_platform_admin: true,
              disabled: false,
              password_hash: params[5],
              oidc_sub: null,
              auth_source: "local",
              last_login_at: new Date(),
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: clientQuery })),
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes("SELECT * FROM users WHERE id = $1")) {
          if (params[0] === "usr_admin") {
            return {
              rowCount: 1,
              rows: [
                {
                  id: "usr_admin",
                  username: "admin",
                  employee_no: null,
                  display_name: "系统管理员",
                  email: null,
                  department: null,
                  department_id: null,
                  leader: null,
                  role: "admin",
                  is_platform_admin: true,
                  disabled: false,
                  password_hash: "scrypt$...",
                  oidc_sub: null,
                  auth_source: "local",
                  last_login_at: null,
                  created_at: new Date(),
                  updated_at: new Date(),
                },
              ],
            };
          }
          return {
            rowCount: 1,
            rows: [
              {
                id: "usr_member",
                username: "alice",
                employee_no: "W00100",
                display_name: "Alice",
                email: null,
                department: null,
                department_id: null,
                leader: null,
                role: "user",
                is_platform_admin: false,
                disabled: false,
                password_hash: null,
                oidc_sub: null,
                auth_source: "wec_work",
                last_login_at: null,
                created_at: new Date(),
                updated_at: new Date(),
              },
            ],
          };
        }
        if (sql.includes("SELECT count(*)::int AS count FROM users WHERE role = 'admin'")) {
          return { rowCount: 1, rows: [{ count: 2 }] };
        }
        return { rowCount: 1, rows: [] };
      }),
    } as unknown as PostgresService;
    const settings = { get: jest.fn().mockResolvedValue(mockOidcSettings()) } as unknown as SettingsService;
    const authService = new AuthService(db, settings, audit);
    const usersService = new UsersService(db, authService, audit);

    const setupRes = await authService.setupInitialAdmin(
      { username: "admin", displayName: "系统管理员", password: "Password123!" },
      { ipAddress: "127.0.0.1", userAgent: "jest" },
    );
    expect(insertedParams[2]).toBeNull();
    expect(setupRes.user.employeeNo).toBeNull();

    await expect(
      usersService.createUser(
        { username: "admin", displayName: "重复管理员", role: "admin" },
        "usr_admin",
        { ipAddress: null, userAgent: null },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      usersService.updateUser(
        "usr_admin",
        { employeeNo: "W00001" },
        "usr_admin",
        { ipAddress: null, userAgent: null },
      ),
    ).rejects.toThrow("不绑定 OA 工号");

    await expect(
      usersService.updateUser(
        "usr_admin",
        { role: "user" },
        "usr_other_admin",
        { ipAddress: null, userAgent: null },
      ),
    ).rejects.toThrow("不能降级为普通成员");

    await expect(
      usersService.deleteUser("usr_admin", "usr_other_admin", { ipAddress: null, userAgent: null }),
    ).rejects.toThrow("不能删除");
  });
});
