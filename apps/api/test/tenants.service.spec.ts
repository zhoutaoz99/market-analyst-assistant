import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { AuthAuditService } from "../src/auth/auth.audit.service";
import { PublicUser } from "../src/auth/auth.types";
import { PostgresService } from "../src/data/postgres.service";
import {
  ALL_TENANT_PERMISSIONS,
  buildCustomPermissionsFromTarget,
  resolveEffectivePermissions,
  ROLE_DEFAULT_PERMISSIONS,
  TenantRequestContext,
} from "../src/tenants/tenant.types";
import { TenantsService } from "../src/tenants/tenants.service";

const META = { ipAddress: "127.0.0.1", userAgent: "jest" };

function makeUser(overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: "usr_owner",
    username: "alice",
    employeeNo: "W00001",
    displayName: "Alice",
    email: "alice@example.com",
    department: "投研部",
    departmentId: "dep_1",
    leader: null,
    role: "user",
    isPlatformAdmin: false,
    defaultTenantId: "tnt_a",
    disabled: false,
    authSource: "wec_work",
    hasPassword: false,
    lastLoginAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeTenantCtx(overrides: {
  role?: "owner" | "admin" | "editor" | "viewer";
  permissions?: TenantRequestContext["permissions"];
  tenantType?: "personal" | "team";
} = {}): TenantRequestContext {
  const role = overrides.role ?? "owner";
  const permissions = overrides.permissions ?? [...ROLE_DEFAULT_PERMISSIONS[role]];
  return {
    tenantId: "tnt_a",
    tenant: {
      id: "tnt_a",
      name: "投研团队空间",
      slug: null,
      type: overrides.tenantType ?? "team",
      ownerUserId: "usr_owner",
      disabled: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    membership: {
      id: "tmb_actor",
      role,
      customPermissions: null,
      status: "active",
      joinedAt: "2026-01-01T00:00:00.000Z",
    },
    permissions,
  };
}

describe("Tenants permission matrix & TenantsService", () => {
  it("computes effective permissions accurately and keeps owner immutable", () => {
    // Owner ignores custom revoke attempts
    const ownerPerms = resolveEffectivePermissions("owner", {
      revoke: ["tenant:manage", "members:manage"],
    });
    expect(ownerPerms).toEqual([...ALL_TENANT_PERMISSIONS]);

    // Viewer granted report generation + AI agent
    const upgradedViewer = resolveEffectivePermissions("viewer", {
      grant: ["reports:write", "agent:use"],
    });
    expect(upgradedViewer).toContain("reports:write");
    expect(upgradedViewer).toContain("agent:use");
    expect(upgradedViewer).not.toContain("members:manage");

    // Editor with documents:delete revoked
    const restrictedEditor = resolveEffectivePermissions("editor", {
      revoke: ["documents:delete"],
    });
    expect(restrictedEditor).not.toContain("documents:delete");
    expect(restrictedEditor).toContain("sources:write");

    // Diff builder returns null when matching role defaults
    expect(
      buildCustomPermissionsFromTarget("viewer", [...ROLE_DEFAULT_PERMISSIONS.viewer]),
    ).toBeNull();

    // Diff builder captures both grant and revoke cleanly
    const diff = buildCustomPermissionsFromTarget("editor", [
      "dashboard:read",
      "sources:read",
      "documents:read",
      "reports:read",
      "members:read",
    ]);
    expect(diff?.grant).toEqual(["members:read"]);
    expect(diff?.revoke).toContain("sources:write");
    expect(diff?.revoke).toContain("documents:delete");
  });

  it("auto-creates personal workspace on first OA login and redeems pending employee_no pre-invitations", async () => {
    const executedSql: Array<{ sql: string; params?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        executedSql.push({ sql, params });
        if (sql.includes("FROM users WHERE id = $1 FOR UPDATE")) {
          return {
            rowCount: 1,
            rows: [{ id: "usr_new", default_tenant_id: null, display_name: "Bob", employee_no: "W00099" }],
          };
        }
        if (sql.includes("FROM tenants t") && sql.includes("t.type = 'personal'")) {
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes("FROM tenant_invitations") && sql.includes("invite_type = 'employee_no'")) {
          return {
            rowCount: 1,
            rows: [
              {
                id: "inv_pre_1",
                tenant_id: "tnt_team_1",
                invite_type: "employee_no",
                target_employee_no: "W00099",
                role: "editor",
                custom_permissions: { revoke: ["documents:delete"] },
                created_by_user_id: "usr_owner",
              },
            ],
          };
        }
        if (sql.includes("SELECT id FROM tenants WHERE id = $1 AND disabled = FALSE")) {
          return { rowCount: 1, rows: [{ id: "tnt_team_1" }] };
        }
        if (sql.includes("SELECT id, status FROM tenant_members WHERE tenant_id = $1 AND user_id = $2")) {
          return { rowCount: 0, rows: [] };
        }
        return { rowCount: 1, rows: [] };
      }),
    };

    const db = {
      transaction: jest.fn(async (fn: (c: typeof client) => Promise<unknown>) => fn(client)),
    } as unknown as PostgresService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthAuditService;
    const service = new TenantsService(db, audit);

    const newUser = makeUser({
      id: "usr_new",
      username: "bob",
      displayName: "Bob",
      employeeNo: "W00099",
      defaultTenantId: null,
    });
    const res = await service.ensurePersonalTenantAndRedeemInvitations(newUser, META);

    expect(res.defaultTenantId).toMatch(/^tnt_/);
    expect(res.activeTenantId).toBe(res.defaultTenantId);
    expect(res.redeemedTenantIds).toEqual(["tnt_team_1"]);

    // Verified personal tenant inserted with type='personal'
    const tenantInsert = executedSql.find((q) => q.sql.includes("INSERT INTO tenants"));
    expect(tenantInsert?.params?.[1]).toBe("Bob的工作空间");

    // Verified pre-invitation redeemed into tenant_members and used_count incremented
    const memberInserts = executedSql.filter((q) => q.sql.includes("INSERT INTO tenant_members"));
    expect(memberInserts).toHaveLength(2);
    expect(memberInserts[1].params?.[1]).toBe("tnt_team_1");
    expect(memberInserts[1].params?.[3]).toBe("editor");
    expect(
      executedSql.some((q) => q.sql.includes("UPDATE tenant_invitations SET used_count = used_count + 1")),
    ).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "tenant.invitation.auto_redeemed",
        tenantId: "tnt_team_1",
        userId: "usr_new",
      }),
    );
  });

  it("supports ADR-3 dual addMember flow: immediate add for existing users and pre-invitation for unregistered employeeNo", async () => {
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT * FROM users WHERE employee_no = $1")) {
        if (params?.[0] === "W00002") {
          return {
            rowCount: 1,
            rows: [
              {
                id: "usr_bob",
                username: "bob",
                display_name: "Bob",
                employee_no: "W00002",
                disabled: false,
              },
            ],
          };
        }
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes("SELECT * FROM tenant_members WHERE tenant_id = $1 AND user_id = $2")) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes("FROM tenant_invitations") && sql.includes("invite_type = 'employee_no'")) {
        return { rowCount: 0, rows: [] };
      }
      return { rowCount: 1, rows: [] };
    });

    const db = { query } as unknown as PostgresService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthAuditService;
    const service = new TenantsService(db, audit);
    const ownerCtx = makeTenantCtx({ role: "owner" });
    const actor = makeUser();

    // Existing employee -> immediate add
    const added = await service.addMember(
      ownerCtx,
      { employeeNo: "w00002", role: "editor" },
      actor,
      META,
    );
    expect(added.mode).toBe("added");
    expect(added.displayName).toBe("Bob");
    expect(query.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO tenant_members"))).toBe(true);

    // Unregistered employee -> pre-invitation
    const preInvited = await service.addMember(
      ownerCtx,
      { employeeNo: "w00888", role: "viewer" },
      actor,
      META,
    );
    expect(preInvited.mode).toBe("pre_invited");
    expect(preInvited.employeeNo).toBe("W00888");
    expect(query.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO tenant_invitations"))).toBe(true);
  });

  it("blocks privilege escalation when non-owner admin assigns admin role, unowned permissions, or modifies owner/admin", async () => {
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM tenant_members tm") && sql.includes("WHERE tm.id = $1 AND tm.tenant_id = $2")) {
        const targetRole = params?.[0] === "tmb_owner" ? "owner" : params?.[0] === "tmb_other_admin" ? "admin" : "editor";
        return {
          rowCount: 1,
          rows: [
            {
              id: params?.[0],
              tenant_id: "tnt_a",
              user_id: params?.[0] === "tmb_self" ? "usr_admin" : "usr_target",
              role: targetRole,
              custom_permissions: null,
              status: "active",
              employee_no: "W00010",
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    const db = { query } as unknown as PostgresService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthAuditService;
    const service = new TenantsService(db, audit);

    // Non-owner admin whose settings:manage permission was revoked
    const limitedAdminCtx = makeTenantCtx({
      role: "admin",
      permissions: ALL_TENANT_PERMISSIONS.filter((p) => p !== "settings:manage"),
    });
    const adminActor = makeUser({ id: "usr_admin", username: "subadmin" });

    // 1. Non-owner admin cannot assign admin role
    await expect(
      service.addMember(limitedAdminCtx, { employeeNo: "W00050", role: "admin" }, adminActor, META),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 2. Non-owner admin cannot grant a permission they do not hold
    await expect(
      service.addMember(
        limitedAdminCtx,
        { employeeNo: "W00050", role: "editor", permissions: ["dashboard:read", "settings:manage"] },
        adminActor,
        META,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 3. Cannot modify owner
    await expect(
      service.updateMember(limitedAdminCtx, "tmb_owner", { role: "viewer" }, adminActor, META),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 4. Non-owner admin cannot modify another admin
    await expect(
      service.updateMember(limitedAdminCtx, "tmb_other_admin", { role: "editor" }, adminActor, META),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 5. Non-owner admin cannot remove another admin
    await expect(
      service.removeMember(limitedAdminCtx, "tmb_other_admin", adminActor, META),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 6. Member cannot disable self
    await expect(
      service.updateMember(limitedAdminCtx, "tmb_self", { status: "disabled" }, adminActor, META),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("throws 403 TENANT_ACCESS_REVOKED when resolving an explicit X-Tenant-Id the user does not belong to", async () => {
    const db = {
      query: jest.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
    } as unknown as PostgresService;
    const audit = { record: jest.fn() } as unknown as AuthAuditService;
    const service = new TenantsService(db, audit);

    try {
      await service.resolveTenantContext("usr_1", "tnt_foreign", "tnt_own");
      fail("Expected ForbiddenException");
    } catch (err) {
      expect(err).toBeInstanceOf(ForbiddenException);
      const response = (err as ForbiddenException).getResponse() as Record<string, unknown>;
      expect(response.code).toBe("TENANT_ACCESS_REVOKED");
    }
  });

  it("rejects expired, revoked, or exhausted invite links and accepts valid links", async () => {
    const baseInvite = {
      id: "inv_1",
      tenant_id: "tnt_team",
      invite_type: "link",
      role: "editor",
      custom_permissions: null,
      max_uses: 5,
      used_count: 1,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      revoked_at: null,
      created_by_user_id: "usr_owner",
      tenant_name: "半导体小组",
      tenant_type: "team",
      tenant_disabled: false,
      inviter_name: "Alice",
    };

    // Expired preview rejected
    const expiredDb = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ ...baseInvite, expires_at: new Date(Date.now() - 1000).toISOString() }],
      }),
    } as unknown as PostgresService;
    const expiredService = new TenantsService(expiredDb, { record: jest.fn() } as unknown as AuthAuditService);
    await expect(expiredService.previewInvitation("valid_long_token_1234", "usr_bob")).rejects.toThrow("已过期");

    // Exhausted preview rejected
    const exhaustedDb = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ ...baseInvite, max_uses: 2, used_count: 2 }],
      }),
    } as unknown as PostgresService;
    const exhaustedService = new TenantsService(exhaustedDb, { record: jest.fn() } as unknown as AuthAuditService);
    await expect(exhaustedService.previewInvitation("valid_long_token_1234", "usr_bob")).rejects.toThrow("最大使用次数");

    // Revoked preview rejected
    const revokedDb = {
      query: jest.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ ...baseInvite, revoked_at: new Date().toISOString() }],
      }),
    } as unknown as PostgresService;
    const revokedService = new TenantsService(revokedDb, { record: jest.fn() } as unknown as AuthAuditService);
    await expect(revokedService.previewInvitation("valid_long_token_1234", "usr_bob")).rejects.toThrow("已被管理员撤销");

    // Valid accept adds membership, increments used_count, switches active_tenant_id
    const txQueries: string[] = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        txQueries.push(sql);
        if (sql.includes("FROM tenant_invitations i") && sql.includes("FOR UPDATE")) {
          return { rowCount: 1, rows: [baseInvite] };
        }
        if (sql.includes("SELECT * FROM tenant_members WHERE tenant_id = $1 AND user_id = $2")) {
          return { rowCount: 0, rows: [] };
        }
        return { rowCount: 1, rows: [] };
      }),
    };
    const validDb = {
      transaction: jest.fn(async (fn: (c: typeof client) => Promise<unknown>) => fn(client)),
    } as unknown as PostgresService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthAuditService;
    const validService = new TenantsService(validDb, audit);

    const accepted = await validService.acceptInvitation(
      "valid_long_token_1234",
      makeUser({ id: "usr_bob", username: "bob", employeeNo: "W00002" }),
      "ses_bob",
      META,
    );
    expect(accepted).toEqual({
      tenantId: "tnt_team",
      tenantName: "半导体小组",
      role: "editor",
      alreadyMember: false,
    });
    expect(txQueries.some((sql) => sql.includes("INSERT INTO tenant_members"))).toBe(true);
    expect(txQueries.some((sql) => sql.includes("UPDATE tenant_invitations SET used_count = used_count + 1"))).toBe(true);
    expect(txQueries.some((sql) => sql.includes("UPDATE user_sessions SET active_tenant_id = $2"))).toBe(true);
  });

  it("ensurePersonalTenantForUser creates personal workspace for active pre-provisioned user and rejects disabled user", async () => {
    // Creates personal workspace for active user without one
    const createdQueries: string[] = [];
    const activeClient = {
      query: jest.fn(async (sql: string) => {
        createdQueries.push(sql);
        if (sql.includes("FROM users") && sql.includes("FOR UPDATE")) {
          return {
            rowCount: 1,
            rows: [{
              id: "usr_pre",
              username: "wangwu",
              display_name: "王五",
              employee_no: "W00300",
              default_tenant_id: null,
              disabled: false,
            }],
          };
        }
        if (sql.includes("FROM tenants") && sql.includes("type = 'personal'")) {
          return { rowCount: 0, rows: [] };
        }
        return { rowCount: 1, rows: [] };
      }),
    };
    const db = {
      transaction: jest.fn(async (fn: (c: typeof activeClient) => Promise<unknown>) => fn(activeClient)),
    } as unknown as PostgresService;
    const service = new TenantsService(db, { record: jest.fn() } as unknown as AuthAuditService);

    const ensured = await service.ensurePersonalTenantForUser("usr_pre");
    expect(ensured.created).toBe(true);
    expect(ensured.name).toBe("王五的工作空间");
    expect(ensured.id.startsWith("tnt_")).toBe(true);
    expect(createdQueries.some((sql) => sql.includes("INSERT INTO tenants"))).toBe(true);
    expect(createdQueries.some((sql) => sql.includes("INSERT INTO tenant_members"))).toBe(true);
    expect(createdQueries.some((sql) => sql.includes("UPDATE users SET default_tenant_id"))).toBe(true);

    // Rejects disabled user with no personal workspace
    const disabledClient = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("FROM users") && sql.includes("FOR UPDATE")) {
          return {
            rowCount: 1,
            rows: [{
              id: "usr_off",
              username: "offboard",
              display_name: "离职员工",
              employee_no: "W00400",
              default_tenant_id: null,
              disabled: true,
            }],
          };
        }
        if (sql.includes("FROM tenants") && sql.includes("type = 'personal'")) {
          return { rowCount: 0, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      }),
    };
    const disabledDb = {
      transaction: jest.fn(async (fn: (c: typeof disabledClient) => Promise<unknown>) => fn(disabledClient)),
    } as unknown as PostgresService;
    const disabledService = new TenantsService(disabledDb, { record: jest.fn() } as unknown as AuthAuditService);
    await expect(disabledService.ensurePersonalTenantForUser("usr_off")).rejects.toThrow("已停用");
  });
});
