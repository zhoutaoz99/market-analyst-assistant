import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { AuthAuditService } from "../src/auth/auth.audit.service";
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
  it("creates a token with mcp_ prefix, stores only SHA-256 hash, and audits creation", async () => {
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
            expires_at: params?.[6],
            last_used_at: null,
            revoked_at: null,
            created_by_user_id: params?.[7],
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
    expect(storedHash).toMatch(/^[a-f0-9]{64}$/);
    expect(storedHash).toBe(hashServiceToken(created.token));
    expect(storedHash).not.toBe(created.token);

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
    await expect(service.create(TENANT_A, { name: "overflow", scopes: ["sources:read"], expiresInDays: 90 }))
      .rejects.toBeInstanceOf(ConflictException);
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
            expires_at: new Date(Date.now() + 86_400_000),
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

  it("revokes token idempotently and rejects cross-tenant revoke with 404", async () => {
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rowCount: 0, rows: [] })
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ id: "stk_1", name: "t1", token_prefix: "mcp_12345678", revoked_at: null }],
        })
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ revoked_at: new Date("2026-12-02T10:00:00Z") }] }),
    } as unknown as PostgresService;
    const audit = makeAudit();
    const service = new ServiceTokensService(db, audit);

    await expect(service.revoke("tnt_other", "stk_1")).rejects.toBeInstanceOf(NotFoundException);
    const revoked = await service.revoke(TENANT_A, "stk_1", "usr_1");
    expect(revoked.revoked).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "service_token.revoked",
      tenantId: TENANT_A,
    }));
  });
});
