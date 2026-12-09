import { ExecutionContext, ForbiddenException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AgentController } from "../src/agent/agent.controller";
import {
  IS_PUBLIC_KEY,
  PERMISSIONS_KEY,
  SKIP_TENANT_SCOPE_KEY,
  TENANT_OWNER_ONLY_KEY,
} from "../src/auth/auth.decorators";
import { OidcSettingsController } from "../src/auth/oidc-settings.controller";
import { UsersController } from "../src/auth/users.controller";
import { DocumentsController } from "../src/documents/documents.controller";
import { IngestionController } from "../src/ingestion/ingestion.controller";
import { McpController } from "../src/mcp/mcp.controller";
import { ProvidersController } from "../src/providers/providers.controller";
import { ReportsController } from "../src/reports/reports.controller";
import { AdminServiceTokensController } from "../src/service-tokens/admin-service-tokens.controller";
import { ServiceTokensController } from "../src/service-tokens/service-tokens.controller";
import { SettingsController } from "../src/settings/settings.controller";
import { AdminSourcesController } from "../src/sources/admin-sources.controller";
import { SourcesController } from "../src/sources/sources.controller";
import { InvitationsController } from "../src/tenants/invitations.controller";
import {
  ROLE_DEFAULT_PERMISSIONS,
  TENANT_HEADER_NAME,
  TenantPermission,
  TenantRequestContext,
  TenantRole,
} from "../src/tenants/tenant.types";
import { TenantsController } from "../src/tenants/tenants.controller";
import { PermissionsGuard, TenantContextGuard } from "../src/tenants/tenants.guards";
import { TenantsService } from "../src/tenants/tenants.service";

function createHttpContext(
  req: Record<string, unknown>,
  controllerClass?: Function,
  methodName?: string,
): ExecutionContext {
  const handler = controllerClass && methodName ? controllerClass.prototype[methodName] : {};
  return {
    getHandler: () => handler,
    getClass: () => controllerClass ?? Object,
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

function makeTenantCtx(role: TenantRole, permissions?: TenantPermission[]): TenantRequestContext {
  return {
    tenantId: "tnt_1",
    tenant: {
      id: "tnt_1",
      name: "团队空间",
      slug: null,
      type: "team",
      ownerUserId: "usr_owner",
      disabled: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    membership: {
      id: "tmb_1",
      role,
      customPermissions: null,
      status: "active",
      joinedAt: "2026-01-01T00:00:00.000Z",
    },
    permissions: permissions ?? [...ROLE_DEFAULT_PERMISSIONS[role]],
  };
}

describe("TenantContextGuard, PermissionsGuard & Controller Permission Matrix", () => {
  it("TenantContextGuard skips @Public and @SkipTenantScope, resolves header/session context, and self-heals missing personal workspace", async () => {
    const resolvedCtx = makeTenantCtx("owner");
    const tenantsService = {
      resolveTenantContext: jest.fn().mockResolvedValue(resolvedCtx),
      ensurePersonalTenantAndRedeemInvitations: jest.fn().mockResolvedValue({
        defaultTenantId: "tnt_personal",
        activeTenantId: "tnt_personal",
        redeemedTenantIds: [],
      }),
    } as unknown as TenantsService;

    // Skips @SkipTenantScope
    const skipReflector = {
      getAllAndOverride: jest.fn((key: string) => (key === SKIP_TENANT_SCOPE_KEY ? true : false)),
    } as unknown as Reflector;
    const skipGuard = new TenantContextGuard(skipReflector, tenantsService);
    expect(await skipGuard.canActivate(createHttpContext({ headers: {} }))).toBe(true);
    expect(tenantsService.resolveTenantContext).not.toHaveBeenCalled();

    // Attaches tenantContext using explicit X-Tenant-Id header
    const normalReflector = {
      getAllAndOverride: jest.fn(() => false),
    } as unknown as Reflector;
    const guard = new TenantContextGuard(normalReflector, tenantsService);
    const req: Record<string, unknown> = {
      headers: { [TENANT_HEADER_NAME]: "tnt_1" },
      auth: { user: { id: "usr_1" }, activeTenantId: "tnt_fallback" },
    };
    expect(await guard.canActivate(createHttpContext(req))).toBe(true);
    expect(tenantsService.resolveTenantContext).toHaveBeenCalledWith("usr_1", "tnt_1", "tnt_fallback");
    expect(req.tenantContext).toBe(resolvedCtx);

    // Self-heals when user has no tenant and no explicit header
    (tenantsService.resolveTenantContext as jest.Mock)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(resolvedCtx);
    const healReq: Record<string, unknown> = {
      headers: {},
      auth: { user: { id: "usr_new", displayName: "New" }, activeTenantId: null },
    };
    expect(await guard.canActivate(createHttpContext(healReq))).toBe(true);
    expect(tenantsService.ensurePersonalTenantAndRedeemInvitations).toHaveBeenCalledTimes(1);
    expect(healReq.tenantContext).toBe(resolvedCtx);
  });

  it("PermissionsGuard enforces @RequirePermissions and @RequireTenantOwner accurately", () => {
    const reflector = new Reflector();
    const guard = new PermissionsGuard(reflector);

    const run = (cls: Function, method: string, ctx: TenantRequestContext) =>
      guard.canActivate(createHttpContext({ tenantContext: ctx }, cls, method));

    // Viewer can read sources/documents/reports, but cannot write/delete/send/manage/agent
    const viewerCtx = makeTenantCtx("viewer");
    expect(run(SourcesController, "listSources", viewerCtx)).toBe(true);
    expect(run(DocumentsController, "list", viewerCtx)).toBe(true);
    expect(run(ReportsController, "list", viewerCtx)).toBe(true);

    expect(() => run(SourcesController, "createMp2RssSource", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(SourcesController, "createWebSource", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(SourcesController, "batchResetSources", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(SourcesController, "batchDeleteSources", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(ServiceTokensController, "create", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(IngestionController, "sync", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(DocumentsController, "importWechatArticle", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(DocumentsController, "delete", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(ReportsController, "generate", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(ReportsController, "send", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(AgentController, "stream", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(SettingsController, "updateDelivery", viewerCtx)).toThrow(ForbiddenException);
    expect(() => run(TenantsController, "addMember", viewerCtx)).toThrow(ForbiddenException);

    // Viewer with custom granted permission succeeds on that specific route
    const customViewerCtx = makeTenantCtx("viewer", [
      ...ROLE_DEFAULT_PERMISSIONS.viewer,
      "reports:send",
    ]);
    expect(run(ReportsController, "send", customViewerCtx)).toBe(true);
    expect(() => run(ReportsController, "generate", customViewerCtx)).toThrow(ForbiddenException);

    // Editor can write sources/docs/reports/agent, but cannot manage members, delivery settings, or service tokens
    const editorCtx = makeTenantCtx("editor");
    expect(run(SourcesController, "createMp2RssSource", editorCtx)).toBe(true);
    expect(run(SourcesController, "createWebSource", editorCtx)).toBe(true);
    expect(run(SourcesController, "batchResetSources", editorCtx)).toBe(true);
    expect(run(SourcesController, "batchDeleteSources", editorCtx)).toBe(true);
    expect(run(DocumentsController, "importWechatArticle", editorCtx)).toBe(true);
    expect(run(AgentController, "stream", editorCtx)).toBe(true);
    expect(() => run(TenantsController, "listMembers", editorCtx)).toThrow(ForbiddenException);
    expect(() => run(SettingsController, "updateDelivery", editorCtx)).toThrow(ForbiddenException);
    expect(() => run(ServiceTokensController, "create", editorCtx)).toThrow(ForbiddenException);

    // Admin can manage members, service tokens & tenant delivery settings, but CANNOT transfer or delete tenant
    const adminCtx = makeTenantCtx("admin");
    expect(run(TenantsController, "addMember", adminCtx)).toBe(true);
    expect(run(SettingsController, "updateDelivery", adminCtx)).toBe(true);
    expect(run(ServiceTokensController, "create", adminCtx)).toBe(true);
    expect(run(ServiceTokensController, "revoke", adminCtx)).toBe(true);
    expect(() => run(TenantsController, "transfer", adminCtx)).toThrow(ForbiddenException);
    expect(() => run(TenantsController, "deleteCurrent", adminCtx)).toThrow(ForbiddenException);

    // Owner passes @RequireTenantOwner
    const ownerCtx = makeTenantCtx("owner");
    expect(run(TenantsController, "transfer", ownerCtx)).toBe(true);
    expect(run(TenantsController, "deleteCurrent", ownerCtx)).toBe(true);
  });

  it("marks platform-only & cross-tenant routes with @SkipTenantScope so they bypass tenant isolation", () => {
    const reflector = new Reflector();
    const skippedRoutes: Array<[Function, string]> = [
      [SettingsController, "getMp2Rss"],
      [SettingsController, "updateMp2Rss"],
      [SettingsController, "getLlm"],
      [SettingsController, "updateLlm"],
      [OidcSettingsController, "getOidc"],
      [UsersController, "list"],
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
      [TenantsController, "listMyTenants"],
      [TenantsController, "createTeamTenant"],
      [TenantsController, "switchTenant"],
      [InvitationsController, "preview"],
      [InvitationsController, "accept"],
    ];

    for (const [cls, method] of skippedRoutes) {
      const handler = cls.prototype[method];
      expect(handler).toBeDefined();
      const skipped = reflector.getAllAndOverride<boolean>(SKIP_TENANT_SCOPE_KEY, [handler, cls]);
      expect(skipped).toBe(true);
    }

    // Sanity check: tenant delivery settings are NOT skipped and require settings:manage
    const deliveryHandler = SettingsController.prototype.updateDelivery;
    expect(
      reflector.getAllAndOverride<boolean>(SKIP_TENANT_SCOPE_KEY, [deliveryHandler, SettingsController]),
    ).toBeFalsy();
    expect(
      reflector.getAllAndOverride<TenantPermission[]>(PERMISSIONS_KEY, [deliveryHandler, SettingsController]),
    ).toEqual(["settings:manage"]);
    expect(
      reflector.getAllAndOverride<boolean>(TENANT_OWNER_ONLY_KEY, [
        TenantsController.prototype.deleteCurrent,
        TenantsController,
      ]),
    ).toBe(true);
    expect(
      reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        TenantsController.prototype.listMembers,
        TenantsController,
      ]),
    ).toBeFalsy();
    expect(
      reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        McpController.prototype.handlePost,
        McpController,
      ]),
    ).toBe(true);
  });
});
