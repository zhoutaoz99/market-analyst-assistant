import { BadRequestException, ExecutionContext, ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthAuditService } from "../src/auth/auth.audit.service";
import { SESSION_COOKIE_NAME } from "../src/auth/auth.crypto";
import { IS_PUBLIC_KEY, ROLES_KEY } from "../src/auth/auth.decorators";
import { RolesGuard, SessionAuthGuard } from "../src/auth/auth.guards";
import { AuthService } from "../src/auth/auth.service";
import { OidcSettingsController } from "../src/auth/oidc-settings.controller";
import { UsersService } from "../src/auth/users.service";
import { PostgresService } from "../src/data/postgres.service";
import { ProvidersController } from "../src/providers/providers.controller";
import { ReportsController } from "../src/reports/reports.controller";
import { AdminServiceTokensController } from "../src/service-tokens/admin-service-tokens.controller";
import { SettingsController } from "../src/settings/settings.controller";
import { AdminSourcesController } from "../src/sources/admin-sources.controller";

function createHttpContext(req: Record<string, unknown>): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

describe("SessionAuthGuard, RolesGuard & UsersService RBAC", () => {
  it("allows @Public() routes and blocks unauthenticated protected routes with 401", async () => {
    const authService = {
      resolveSession: jest.fn().mockResolvedValue(null),
    } as unknown as AuthService;

    const publicReflector = {
      getAllAndOverride: jest.fn((key: string) => (key === IS_PUBLIC_KEY ? true : undefined)),
    } as unknown as Reflector;
    const publicGuard = new SessionAuthGuard(publicReflector, authService);
    expect(await publicGuard.canActivate(createHttpContext({ headers: {} }))).toBe(true);

    const protectedReflector = {
      getAllAndOverride: jest.fn(() => false),
    } as unknown as Reflector;
    const protectedGuard = new SessionAuthGuard(protectedReflector, authService);
    await expect(
      protectedGuard.canActivate(createHttpContext({ headers: {} })),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const validSession = {
      sessionId: "ses_1",
      user: { id: "usr_1", role: "user", displayName: "Member" },
    };
    (authService.resolveSession as jest.Mock).mockResolvedValueOnce(validSession);
    const req: Record<string, unknown> = { headers: { cookie: `${SESSION_COOKIE_NAME}=tok_1234567890123456` } };
    expect(await protectedGuard.canActivate(createHttpContext(req))).toBe(true);
    expect(req.auth).toBe(validSession);
  });

  it("enforces admin role on @Roles('admin') routes (system settings protection)", () => {
    const reflector = {
      getAllAndOverride: jest.fn((key: string) => (key === ROLES_KEY ? ["admin"] : undefined)),
    } as unknown as Reflector;
    const rolesGuard = new RolesGuard(reflector);

    expect(
      rolesGuard.canActivate(
        createHttpContext({ auth: { user: { id: "usr_admin", role: "admin" } } }),
      ),
    ).toBe(true);

    expect(() =>
      rolesGuard.canActivate(
        createHttpContext({ auth: { user: { id: "usr_member", role: "user" } } }),
      ),
    ).toThrow(ForbiddenException);
  });

  it("allows regular users to access delivery settings while restricting other settings to admins", () => {
    const reflector = new Reflector();
    const rolesGuard = new RolesGuard(reflector);

    const checkAccess = (
      controllerClass: Function,
      methodName: string,
      role: "admin" | "user",
    ) => {
      const handler = controllerClass.prototype[methodName];
      expect(handler).toBeDefined();
      const ctx = {
        getHandler: () => handler,
        getClass: () => controllerClass,
        switchToHttp: () => ({
          getRequest: () => ({ auth: { user: { id: `usr_${role}`, role } } }),
        }),
      } as unknown as ExecutionContext;
      return rolesGuard.canActivate(ctx);
    };

    // Delivery settings: both regular user and admin can read & update
    expect(checkAccess(SettingsController, "getDelivery", "user")).toBe(true);
    expect(checkAccess(SettingsController, "updateDelivery", "user")).toBe(true);
    expect(checkAccess(SettingsController, "getDelivery", "admin")).toBe(true);
    expect(checkAccess(SettingsController, "updateDelivery", "admin")).toBe(true);

    // Other settings & connectivity tests: admin only
    const adminOnlyRoutes: Array<[Function, string]> = [
      [SettingsController, "getMp2Rss"],
      [SettingsController, "updateMp2Rss"],
      [SettingsController, "getLlm"],
      [SettingsController, "updateLlm"],
      [OidcSettingsController, "getOidc"],
      [OidcSettingsController, "updateOidc"],
      [OidcSettingsController, "testOidc"],
      [AdminServiceTokensController, "listTargets"],
      [AdminServiceTokensController, "list"],
      [AdminServiceTokensController, "create"],
      [AdminServiceTokensController, "reveal"],
      [AdminServiceTokensController, "rotate"],
      [AdminServiceTokensController, "revoke"],
      [AdminServiceTokensController, "usage"],
      [AdminSourcesController, "listTargets"],
      [AdminSourcesController, "list"],
      [AdminSourcesController, "listDocuments"],
      [AdminSourcesController, "getDocument"],
      [ProvidersController, "testSettings"],
      [ReportsController, "testLlm"],
    ];

    for (const [cls, method] of adminOnlyRoutes) {
      expect(checkAccess(cls, method, "admin")).toBe(true);
      expect(() => checkAccess(cls, method, "user")).toThrow(ForbiddenException);
    }
  });

  it("prevents demoting or disabling the last active admin and revokes sessions on disable", async () => {
    const adminRow = {
      id: "usr_admin",
      username: "admin",
      employee_no: "W00001",
      display_name: "Admin",
      email: null,
      department: null,
      department_id: null,
      leader: null,
      role: "admin",
      disabled: false,
      password_hash: "scrypt$...",
      oidc_sub: null,
      auth_source: "local",
      last_login_at: null,
      created_at: new Date(),
      updated_at: new Date(),
    };
    const memberRow = { ...adminRow, id: "usr_member", username: "member", employee_no: "W00002", role: "user" };

    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT * FROM users WHERE id = $1")) {
        return { rowCount: 1, rows: [params?.[0] === "usr_admin" ? adminRow : memberRow] };
      }
      if (sql.includes("SELECT count(*)::int AS count FROM users WHERE role = 'admin'")) {
        return { rowCount: 1, rows: [{ count: 1 }] };
      }
      if (sql.includes("UPDATE users")) {
        return { rowCount: 1, rows: [{ ...memberRow, disabled: true }] };
      }
      return { rowCount: 1, rows: [] };
    });

    const db = { query } as unknown as PostgresService;
    const auth = { revokeAllUserSessions: jest.fn().mockResolvedValue(2) } as unknown as AuthService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthAuditService;
    const users = new UsersService(db, auth, audit);

    // Cannot disable self
    await expect(
      users.updateUser("usr_admin", { disabled: true }, "usr_admin", { ipAddress: null, userAgent: null }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Cannot demote last active admin
    await expect(
      users.updateUser("usr_admin", { role: "user" }, "usr_other_admin", { ipAddress: null, userAgent: null }),
    ).rejects.toThrow("至少需要保留一名启用状态的管理员");

    // Disabling a regular user revokes all active sessions
    const updated = await users.updateUser(
      "usr_member",
      { disabled: true },
      "usr_admin",
      { ipAddress: "127.0.0.1", userAgent: "jest" },
    );
    expect(updated.disabled).toBe(true);
    expect(auth.revokeAllUserSessions).toHaveBeenCalledWith("usr_member");
  });
});
