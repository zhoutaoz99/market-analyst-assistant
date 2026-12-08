import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { AuthAuditService } from "../src/auth/auth.audit.service";
import { sealAuthSecret, unsealAuthSecret } from "../src/auth/auth.crypto";
import { PostgresService } from "../src/data/postgres.service";
import {
  hashServiceToken,
  MAX_ACTIVE_TOKENS_PER_TENANT,
  ServiceTokensService,
} from "../src/service-tokens/service-tokens.service";

const TENANT_A = "tnt_alpha";

function makeAudit() {
  return { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthAuditService;
}

describe("ServiceTokensService", () => {
  it("creates a token with mcp_ prefix, stores SHA-256 hash + AES-256-GCM ciphertext, and audits creation", async () => {
    const clientQuery = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT count(*)::int")) return { rowCount: 1, rows: [{ count: 2 }] };
      if (sql.includes("INSERT INTO service_tokens")) {
        return {
          rowCount: 1,
          rows: [{
            id: params?.[0],
            tenant_id: params?.[1],
            name: params?.[2],
            token_prefix: params?.[3],
            scopes: ["sources:read", "sync:claim"],
            expires_at: params?.[7],
            last_used_at: null,
            revoked_at: null,
            created_by_user_id: params?.[8],
            created_at: new Date("2026-12-02T10:00:00Z"),
          }],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: clientQuery })),
    } as unknown as PostgresService;
    const audit = makeAudit();
    const service = new ServiceTokensService(db, audit);

    const created = await service.create(
      TENANT_A,
      { name: "octop-collector", scopes: ["sources:read", "sync:claim"], expiresInDays: 90 },
      "usr_1",
      { ipAddress: "127.0.0.1", userAgent: "jest" },
    );

    expect(created.token.startsWith("mcp_")).toBe(true);
    expect(created.token.length).toBeGreaterThanOrEqual(40);
    expect(created.token.length).toBeLessThanOrEqual(64);
    expect(created.token_prefix).toBe(created.token.slice(0, 12));

    const insertCall = clientQuery.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO service_tokens"));
    const storedHash = String(insertCall?.[1]?.[4] ?? "");
    const storedCiphertext = String(insertCall?.[1]?.[5] ?? "");
    expect(storedHash).toMatch(/^[a-f0-9]{64}$/);
    expect(storedHash).toBe(hashServiceToken(created.token));
    expect(storedHash).not.toBe(created.token);
    expect(storedCiphertext).toBeTruthy();
    expect(storedCiphertext).not.toBe(created.token);
    expect(unsealAuthSecret(storedCiphertext)).toBe(created.token);

    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "service_token.created",
      tenantId: TENANT_A,
    }));
  });

  it("rejects unknown scopes, invalid expiry, and tenant token limit overflow", async () => {
    const db = {
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({
          query: jest.fn().mockResolvedValue({
            rowCount: 1,
            rows: [{ count: MAX_ACTIVE_TOKENS_PER_TENANT }],
          }),
        })),
    } as unknown as PostgresService;
    const service = new ServiceTokensService(db, makeAudit());

    await expect(service.create(TENANT_A, { name: "bad", scopes: ["unknown:scope"] }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create(TENANT_A, { name: "bad", scopes: ["sources:read"], expiresInDays: 400 }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create(TENANT_A, { name: "bad", scopes: ["sources:read"], expiresInDays: -1 }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create(TENANT_A, { name: "bad", scopes: ["sources:read"], expiresInDays: 1.5 }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create(TENANT_A, { name: "bad", scopes: ["sources:read"], expiresInDays: false }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create(TENANT_A, { name: "overflow", scopes: ["sources:read"], expiresInDays: 90 }))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it("defaults to unlimited expiry (expires_at = null) when omitted, null, empty, or 0", async () => {
    const insertedExpires: unknown[] = [];
    const clientQuery = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT count(*)::int")) return { rowCount: 1, rows: [{ count: 0 }] };
      if (sql.includes("INSERT INTO service_tokens")) {
        insertedExpires.push(params?.[7]);
        return {
          rowCount: 1,
          rows: [{
            id: params?.[0],
            tenant_id: params?.[1],
            name: params?.[2],
            token_prefix: params?.[3],
            scopes: ["sources:read"],
            expires_at: params?.[7],
            last_used_at: null,
            revoked_at: null,
            created_by_user_id: params?.[8],
            created_at: new Date("2026-12-02T10:00:00Z"),
          }],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: clientQuery })),
    } as unknown as PostgresService;
    const service = new ServiceTokensService(db, makeAudit());

    for (const expiresInDays of [undefined, null, "", 0, "0"]) {
      const created = await service.create(
        TENANT_A,
        { name: "unlimited-collector", scopes: ["sources:read"], expiresInDays },
        "usr_1",
      );
      expect(created.expires_at).toBeNull();
    }
    expect(insertedExpires).toEqual([null, null, null, null, null]);
  });

  it("preserves unlimited expiry on rotate and retains finite duration for expiring tokens", async () => {
    const rotatedExpires: Array<Date | null> = [];
    const makeDb = (oldRow: Record<string, unknown>) =>
      ({
        transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
          cb({
            query: jest.fn(async (sql: string, params?: unknown[]) => {
              if (sql.includes("FROM service_tokens") && sql.includes("FOR UPDATE")) {
                return { rowCount: 1, rows: [oldRow] };
              }
              if (sql.includes("DELETE FROM service_tokens")) {
                return { rowCount: 1, rows: [] };
              }
              if (sql.includes("INSERT INTO service_tokens")) {
                rotatedExpires.push((params?.[7] ?? null) as Date | null);
                return {
                  rowCount: 1,
                  rows: [{
                    id: params?.[0],
                    tenant_id: params?.[1],
                    name: params?.[2],
                    token_prefix: params?.[3],
                    scopes: ["sources:read"],
                    expires_at: params?.[7] ?? null,
                    last_used_at: null,
                    revoked_at: null,
                    created_by_user_id: params?.[8],
                    created_at: new Date(),
                  }],
                };
              }
              return { rowCount: 1, rows: [] };
            }),
          })),
      }) as unknown as PostgresService;

    const unlimitedService = new ServiceTokensService(
      makeDb({
        id: "stk_unlim",
        tenant_id: TENANT_A,
        name: "collector-unlim",
        token_prefix: "mcp_unlim123",
        scopes: ["sources:read"],
        expires_at: null,
        last_used_at: null,
        revoked_at: null,
        created_by_user_id: "usr_1",
        created_at: new Date("2026-12-01T00:00:00Z"),
      }),
      makeAudit(),
    );
    const rotatedUnlimited = await unlimitedService.rotate(TENANT_A, "stk_unlim", "usr_1");
    expect(rotatedUnlimited.expires_at).toBeNull();
    expect(rotatedExpires[0]).toBeNull();

    const finiteService = new ServiceTokensService(
      makeDb({
        id: "stk_30d",
        tenant_id: TENANT_A,
        name: "collector-30d",
        token_prefix: "mcp_30d12345",
        scopes: ["sources:read"],
        expires_at: new Date("2026-12-31T00:00:00Z"),
        last_used_at: null,
        revoked_at: null,
        created_by_user_id: "usr_1",
        created_at: new Date("2026-12-01T00:00:00Z"),
      }),
      makeAudit(),
    );
    const before = Date.now();
    const rotatedFinite = await finiteService.rotate(TENANT_A, "stk_30d", "usr_1");
    expect(rotatedFinite.expires_at).not.toBeNull();
    const rotatedDays = Math.round((Date.parse(rotatedFinite.expires_at!) - before) / 86_400_000);
    expect(rotatedDays).toBe(30);
  });

  it("authenticates valid token, updates last_used_at with 5m throttle, and rejects revoked/expired/disabled", async () => {
    const rawToken = `mcp_${"A".repeat(43)}`;
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{
            id: "stk_1",
            tenant_id: TENANT_A,
            scopes: ["sources:read", "sync:claim"],
            expires_at: null,
            revoked_at: null,
            tenant_disabled: false,
          }],
        })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{
            id: "stk_2",
            tenant_id: TENANT_A,
            scopes: ["sources:read"],
            expires_at: null,
            revoked_at: new Date("2026-12-01T00:00:00Z"),
            tenant_disabled: false,
          }],
        })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{
            id: "stk_3",
            tenant_id: TENANT_A,
            scopes: ["sources:read"],
            expires_at: new Date(Date.now() - 1000),
            revoked_at: null,
            tenant_disabled: false,
          }],
        })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{
            id: "stk_4",
            tenant_id: TENANT_A,
            scopes: ["sources:read"],
            expires_at: null,
            revoked_at: null,
            tenant_disabled: true,
          }],
        }),
    } as unknown as PostgresService;
    const service = new ServiceTokensService(db, makeAudit());

    await expect(service.authenticateBearerToken("bad-format")).resolves.toEqual({
      ok: false,
      reason: "invalid_format",
    });
    await expect(service.authenticateBearerToken(rawToken)).resolves.toEqual({
      ok: true,
      tokenId: "stk_1",
      tenantId: TENANT_A,
      scopes: ["sources:read", "sync:claim"],
    });
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("interval '5 minutes'"),
      ["stk_1"],
    );
    await expect(service.authenticateBearerToken(rawToken)).resolves.toMatchObject({
      ok: false,
      reason: "revoked",
    });
    await expect(service.authenticateBearerToken(rawToken)).resolves.toMatchObject({
      ok: false,
      reason: "expired",
    });
    await expect(service.authenticateBearerToken(rawToken)).resolves.toMatchObject({
      ok: false,
      reason: "tenant_disabled",
    });
  });

  it("hard-deletes token cleanly and rejects cross-tenant delete with 404", async () => {
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rowCount: 0, rows: [] })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ id: "stk_1", name: "t1", token_prefix: "mcp_12345678", revoked_at: null }],
        })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] }),
    } as unknown as PostgresService;
    const audit = makeAudit();
    const service = new ServiceTokensService(db, audit);

    await expect(service.revoke("tnt_other", "stk_1")).rejects.toBeInstanceOf(NotFoundException);
    const revoked = await service.revoke(TENANT_A, "stk_1", "usr_1");
    expect(revoked.deleted).toBe(true);
    expect(revoked.revoked).toBe(true);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM service_tokens"),
      ["stk_1", TENANT_A],
    );
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "service_token.revoked",
      tenantId: TENANT_A,
    }));
  });

  it("reveals active encrypted token with audit, computes can_copy in list, and blocks revoked/expired/legacy/cross-tenant", async () => {
    const rawToken = `mcp_${"B".repeat(43)}`;
    const sealed = sealAuthSecret(rawToken);
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({
          rowCount: 2,
          rows: [
            {
              id: "stk_copyable",
              tenant_id: TENANT_A,
              name: "active-token",
              token_prefix: rawToken.slice(0, 12),
              has_ciphertext: true,
              scopes: ["sources:read"],
              expires_at: new Date(Date.now() + 86_400_000),
              last_used_at: null,
              revoked_at: null,
              created_by_user_id: "usr_1",
              created_at: new Date("2026-12-02T10:00:00Z"),
            },
            {
              id: "stk_legacy",
              tenant_id: TENANT_A,
              name: "legacy-token",
              token_prefix: "mcp_legacy12",
              has_ciphertext: false,
              scopes: ["sources:read"],
              expires_at: new Date(Date.now() + 86_400_000),
              last_used_at: null,
              revoked_at: null,
              created_by_user_id: "usr_1",
              created_at: new Date("2026-12-01T10:00:00Z"),
            },
          ],
        })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{
            id: "stk_copyable",
            name: "active-token",
            token_prefix: rawToken.slice(0, 12),
            token_ciphertext: sealed,
            expires_at: new Date(Date.now() + 86_400_000),
            revoked_at: null,
          }],
        })
        .mockResolvedValueOnce({ rowCount: 0, rows: [] })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{
            id: "stk_revoked",
            name: "revoked-token",
            token_prefix: "mcp_revoked1",
            token_ciphertext: null,
            expires_at: null,
            revoked_at: new Date("2026-12-02T00:00:00Z"),
          }],
        })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{
            id: "stk_expired",
            name: "expired-token",
            token_prefix: "mcp_expired1",
            token_ciphertext: sealed,
            expires_at: new Date(Date.now() - 1000),
            revoked_at: null,
          }],
        })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{
            id: "stk_legacy",
            name: "legacy-token",
            token_prefix: "mcp_legacy12",
            token_ciphertext: null,
            expires_at: new Date(Date.now() + 86_400_000),
            revoked_at: null,
          }],
        }),
    } as unknown as PostgresService;
    const audit = makeAudit();
    const service = new ServiceTokensService(db, audit);

    const listed = await service.list(TENANT_A);
    expect(listed.items[0].can_copy).toBe(true);
    expect(listed.items[1].can_copy).toBe(false);

    const revealed = await service.reveal(TENANT_A, "stk_copyable", "usr_1");
    expect(revealed.token).toBe(rawToken);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "service_token.revealed",
      tenantId: TENANT_A,
    }));

    await expect(service.reveal("tnt_other", "stk_copyable")).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.reveal(TENANT_A, "stk_revoked")).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.reveal(TENANT_A, "stk_expired")).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.reveal(TENANT_A, "stk_legacy")).rejects.toBeInstanceOf(ConflictException);
  });
});
