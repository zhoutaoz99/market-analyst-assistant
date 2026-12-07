import { BadRequestException } from "@nestjs/common";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { AuthAuditService } from "../src/auth/auth.audit.service";
import { sha256Hex } from "../src/auth/auth.crypto";
import { AuthService } from "../src/auth/auth.service";
import { OidcFlowError, OidcService, validateOidcSettingsUpdate } from "../src/auth/oidc.service";
import { PostgresService } from "../src/data/postgres.service";
import { SettingsService } from "../src/settings/settings.service";
import { OidcSettings } from "../src/settings/settings.types";

const ISSUER = "https://work.example.com/idp";
const CLIENT_ID = "app_7f3c9a1b2d4e5f60";
const CLIENT_SECRET = "sec+with/special=chars";
const REDIRECT_URI = "https://app.example.com/auth/callback";
const POST_LOGOUT_URI = "https://app.example.com/logout/done";

function baseConfig(overrides: Partial<OidcSettings> = {}): OidcSettings {
  return {
    enabled: true,
    issuer: ISSUER,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    isPublic: false,
    tokenEndpointAuthMethod: "client_secret_basic",
    redirectUri: REDIRECT_URI,
    postLogoutRedirectUri: POST_LOGOUT_URI,
    scopes: "openid profile email employee",
    allowJit: true,
    requireEmployeeNo: true,
    adminEmployeeNos: ["W00001"],
    localLoginEnabled: true,
    sessionTtlHours: 8,
    buttonLabel: "使用 wec-work 统一认证登录",
    autoRedirect: false,
    ...overrides,
  };
}

describe("OidcService (wec-work OIDC Authorization Code + PKCE S256)", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("validates OIDC settings strictly (scopes, wildcards, secret, rollback guard)", () => {
    const current = baseConfig({ clientSecret: "" });
    expect(() =>
      validateOidcSettingsUpdate(
        {
          ...current,
          scopes: "profile email",
          clientSecret: "sec",
        },
        current,
      ),
    ).toThrow(BadRequestException);

    expect(() =>
      validateOidcSettingsUpdate(
        {
          ...current,
          redirectUri: "https://app.example.com/auth/*",
          clientSecret: "sec",
        },
        current,
      ),
    ).toThrow("不能包含通配符");

    expect(() =>
      validateOidcSettingsUpdate(
        {
          ...current,
          enabled: false,
          localLoginEnabled: false,
        },
        current,
      ),
    ).toThrow("关闭本地密码登录前，必须先启用 wec-work 统一认证");

    const publicValidated = validateOidcSettingsUpdate(
      {
        ...current,
        isPublic: true,
        clientSecret: "",
      },
      current,
    );
    expect(publicValidated.tokenEndpointAuthMethod).toBe("none");
    expect(publicValidated.clientSecret).toBe("");
  });

  it("executes full Authorization Code + PKCE S256 + RS256 JWKS key rotation + JIT admin mapping + global logout", async () => {
    const key1 = await generateKeyPair("RS256");
    const key2 = await generateKeyPair("RS256");
    const jwk1 = { ...(await exportJWK(key1.publicKey)), kid: "key-v1", use: "sig", alg: "RS256" };
    const jwk2 = { ...(await exportJWK(key2.publicKey)), kid: "key-v2", use: "sig", alg: "RS256" };

    let jwksFetchCount = 0;
    let savedStateRow: Record<string, unknown> | null = null;
    let savedUserRow: Record<string, unknown> | null = null;
    let capturedTokenAuthHeader = "";
    let capturedTokenBody = "";

    const db = {
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes("INSERT INTO oidc_auth_states")) {
          savedStateRow = {
            state_hash: params[0],
            nonce: params[1],
            code_verifier_enc: params[2],
            redirect_uri: params[3],
            return_to: params[4],
            browser_nonce_hash: params[5],
            expires_at: params[6],
            consumed_at: null,
          };
          return { rowCount: 1, rows: [] };
        }
        if (sql.includes("UPDATE oidc_auth_states")) {
          if (savedStateRow && savedStateRow.state_hash === params[0] && !savedStateRow.consumed_at) {
            savedStateRow.consumed_at = new Date();
            return { rowCount: 1, rows: [savedStateRow] };
          }
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes("SELECT * FROM users WHERE employee_no = $1")) {
          return savedUserRow ? { rowCount: 1, rows: [savedUserRow] } : { rowCount: 0, rows: [] };
        }
        if (sql.includes("SELECT id FROM users WHERE username = $1")) {
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes("INSERT INTO users")) {
          savedUserRow = {
            id: params[0],
            username: params[1],
            employee_no: params[2],
            display_name: params[3],
            email: params[4],
            department: params[5],
            department_id: params[6],
            leader: params[7],
            role: params[8],
            disabled: false,
            password_hash: null,
            oidc_sub: params[9],
            auth_source: "wec_work",
            last_login_at: new Date(),
            created_at: new Date(),
            updated_at: new Date(),
          };
          return { rowCount: 1, rows: [savedUserRow] };
        }
        return { rowCount: 0, rows: [] };
      }),
    } as unknown as PostgresService;

    const settings = {
      get: jest.fn().mockResolvedValue(baseConfig()),
    } as unknown as SettingsService;
    const auth = {
      createSession: jest.fn().mockResolvedValue({
        sessionId: "ses_oidc_1",
        token: "session_raw_token",
        ttlSeconds: 28800,
        expiresAt: new Date(Date.now() + 28800_000).toISOString(),
      }),
    } as unknown as AuthService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthAuditService;

    const service = new OidcService(db, settings, auth, audit);

    // Prime fetch mock: Discovery + JWKS (initially only key-v1, then rotated to key-v1 + key-v2)
    let idTokenToIssue = "";
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${ISSUER}/.well-known/openid-configuration`) {
        return new Response(
          JSON.stringify({
            issuer: ISSUER,
            authorization_endpoint: `${ISSUER}/authorize`,
            token_endpoint: `${ISSUER}/token`,
            userinfo_endpoint: `${ISSUER}/userinfo`,
            jwks_uri: `${ISSUER}/jwks.json`,
            end_session_endpoint: `${ISSUER}/logout`,
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
            id_token_signing_alg_values_supported: ["RS256"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === `${ISSUER}/jwks.json`) {
        jwksFetchCount += 1;
        const keys = jwksFetchCount === 1 ? [jwk1] : [jwk1, jwk2];
        return new Response(JSON.stringify({ keys }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === `${ISSUER}/token`) {
        capturedTokenAuthHeader = String((init?.headers as Record<string, string>)?.Authorization ?? "");
        capturedTokenBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            access_token: "access.jwt.token",
            token_type: "Bearer",
            expires_in: 600,
            id_token: idTokenToIssue,
            scope: "openid profile email employee",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    // Warm JWKS cache with key-v1 first (simulating cached JWKS before rotation)
    await service.getJwks(`${ISSUER}/jwks.json`, false);
    expect(jwksFetchCount).toBe(1);

    // 1. Start authorization
    const start = await service.startAuthorization("/reports", { ipAddress: "10.0.0.1", userAgent: "jest" });
    const authUrl = new URL(start.authorizeUrl);
    expect(authUrl.origin + authUrl.pathname).toBe(`${ISSUER}/authorize`);
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(REDIRECT_URI);
    const state = authUrl.searchParams.get("state")!;
    const nonce = authUrl.searchParams.get("nonce")!;
    expect(state.length).toBeGreaterThan(20);
    expect(nonce.length).toBeGreaterThan(20);

    // Sign ID Token with rotated key-v2 (unknown kid triggers 1-time JWKS refresh!)
    idTokenToIssue = await new SignJWT({
      sub: "u:42",
      sid: "sid_abc",
      nonce,
      employee_no: "w00001",
      name: "张总",
      email: "zhang@example.com",
      department: "投研部",
      amr: ["oa"],
    })
      .setProtectedHeader({ alg: "RS256", kid: "key-v2" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(key2.privateKey);

    // 2. Callback succeeds, refreshes JWKS on unknown kid, JIT creates admin for W00001
    const callbackResult = await service.handleCallback({
      code: "auth_code_once",
      state,
      browserNonce: start.browserNonce,
      meta: { ipAddress: "10.0.0.1", userAgent: "jest" },
    });

    expect(jwksFetchCount).toBe(2);
    expect(callbackResult.user.employeeNo).toBe("W00001");
    expect(callbackResult.user.role).toBe("admin");
    expect(callbackResult.user.department).toBe("投研部");
    expect(callbackResult.returnTo).toBe("/reports");

    // Verify RFC 6749 §2.3.1 Basic Auth encoding + PKCE code_verifier sent to token endpoint
    const expectedBasic = `Basic ${Buffer.from(
      `${encodeURIComponent(CLIENT_ID)}:${encodeURIComponent(CLIENT_SECRET)}`,
      "utf8",
    ).toString("base64")}`;
    expect(capturedTokenAuthHeader).toBe(expectedBasic);
    expect(capturedTokenBody).toContain("grant_type=authorization_code");
    expect(capturedTokenBody).toContain("code_verifier=");

    // 3. Replaying the same state must fail immediately
    await expect(
      service.handleCallback({
        code: "auth_code_once",
        state,
        browserNonce: start.browserNonce,
        meta: { ipAddress: "10.0.0.1", userAgent: "jest" },
      }),
    ).rejects.toBeInstanceOf(OidcFlowError);

    // 4. Global logout URL includes id_token_hint & post_logout_redirect_uri
    const logoutUrl = await service.buildGlobalLogoutUrl(idTokenToIssue);
    expect(logoutUrl).not.toBeNull();
    const parsedLogout = new URL(logoutUrl!);
    expect(parsedLogout.origin + parsedLogout.pathname).toBe(`${ISSUER}/logout`);
    expect(parsedLogout.searchParams.get("id_token_hint")).toBe(idTokenToIssue);
    expect(parsedLogout.searchParams.get("post_logout_redirect_uri")).toBe(POST_LOGOUT_URI);
  });

  it("denies OIDC login when employee_no is missing or JIT is disabled or nonce mismatches", async () => {
    const key = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(key.publicKey)), kid: "k1", use: "sig", alg: "RS256" };
    let currentConfig = baseConfig();
    let issuedIdToken = "";
    let stateStore = new Map<string, Record<string, unknown>>();

    const db = {
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes("INSERT INTO oidc_auth_states")) {
          stateStore.set(String(params[0]), {
            state_hash: params[0],
            nonce: params[1],
            code_verifier_enc: params[2],
            redirect_uri: params[3],
            return_to: params[4],
            browser_nonce_hash: params[5],
            expires_at: params[6],
            consumed_at: null,
          });
          return { rowCount: 1, rows: [] };
        }
        if (sql.includes("UPDATE oidc_auth_states")) {
          const row = stateStore.get(String(params[0]));
          if (row && !row.consumed_at) {
            row.consumed_at = new Date();
            return { rowCount: 1, rows: [row] };
          }
          return { rowCount: 0, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      }),
    } as unknown as PostgresService;

    const settings = { get: jest.fn(async () => currentConfig) } as unknown as SettingsService;
    const auth = { createSession: jest.fn() } as unknown as AuthService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthAuditService;
    const service = new OidcService(db, settings, auth, audit);

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return new Response(
          JSON.stringify({
            issuer: ISSUER,
            authorization_endpoint: `${ISSUER}/authorize`,
            token_endpoint: `${ISSUER}/token`,
            jwks_uri: `${ISSUER}/jwks.json`,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/jwks.json")) {
        return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
      }
      return new Response(JSON.stringify({ id_token: issuedIdToken, access_token: "a" }), { status: 200 });
    }) as typeof fetch;

    // Case A: wrong nonce
    const s1 = await service.startAuthorization("/dashboard", { ipAddress: null, userAgent: null });
    const u1 = new URL(s1.authorizeUrl);
    issuedIdToken = await new SignJWT({ sub: "u:9", nonce: "wrong-nonce", employee_no: "W00999" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key.privateKey);
    await expect(
      service.handleCallback({
        code: "c1",
        state: u1.searchParams.get("state")!,
        browserNonce: s1.browserNonce,
        meta: { ipAddress: null, userAgent: null },
      }),
    ).rejects.toThrow("nonce");

    // Case B: missing employee_no
    const s2 = await service.startAuthorization("/dashboard", { ipAddress: null, userAgent: null });
    const u2 = new URL(s2.authorizeUrl);
    issuedIdToken = await new SignJWT({ sub: "u:9", nonce: u2.searchParams.get("nonce")! })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key.privateKey);
    await expect(
      service.handleCallback({
        code: "c2",
        state: u2.searchParams.get("state")!,
        browserNonce: s2.browserNonce,
        meta: { ipAddress: null, userAgent: null },
      }),
    ).rejects.toThrow("没有 OA 工号");

    // Case C: JIT disabled and user not pre-provisioned
    currentConfig = baseConfig({ allowJit: false });
    const s3 = await service.startAuthorization("/dashboard", { ipAddress: null, userAgent: null });
    const u3 = new URL(s3.authorizeUrl);
    issuedIdToken = await new SignJWT({
      sub: "u:10",
      nonce: u3.searchParams.get("nonce")!,
      employee_no: "W00777",
    })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key.privateKey);
    await expect(
      service.handleCallback({
        code: "c3",
        state: u3.searchParams.get("state")!,
        browserNonce: s3.browserNonce,
        meta: { ipAddress: null, userAgent: null },
      }),
    ).rejects.toThrow("账号未开通");

    // Verify no browser CSRF mismatch slips through
    const s4 = await service.startAuthorization("/dashboard", { ipAddress: null, userAgent: null });
    const u4 = new URL(s4.authorizeUrl);
    expect(sha256Hex(s4.browserNonce)).not.toBe(sha256Hex("attacker-cookie"));
    await expect(
      service.handleCallback({
        code: "c4",
        state: u4.searchParams.get("state")!,
        browserNonce: "attacker-cookie",
        meta: { ipAddress: null, userAgent: null },
      }),
    ).rejects.toThrow("浏览器登录会话校验失败");
  });

  it("maps built-in admin strictly via IdP-signed account_type=system_admin and ignores bare preferred_username=admin", async () => {
    const key = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(key.publicKey)), kid: "k-admin", use: "sig", alg: "RS256" };
    let currentConfig = baseConfig({ adminEmployeeNos: [], allowJit: false, requireEmployeeNo: true });
    let issuedIdToken = "";
    const stateStore = new Map<string, Record<string, unknown>>();
    const users = new Map<string, Record<string, unknown>>([
      [
        "usr_local_admin",
        {
          id: "usr_local_admin",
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
    ]);

    const db = {
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes("INSERT INTO oidc_auth_states")) {
          stateStore.set(String(params[0]), {
            state_hash: params[0],
            nonce: params[1],
            code_verifier_enc: params[2],
            redirect_uri: params[3],
            return_to: params[4],
            browser_nonce_hash: params[5],
            expires_at: params[6],
            consumed_at: null,
          });
          return { rowCount: 1, rows: [] };
        }
        if (sql.includes("UPDATE oidc_auth_states")) {
          const row = stateStore.get(String(params[0]));
          if (row && !row.consumed_at) {
            row.consumed_at = new Date();
            return { rowCount: 1, rows: [row] };
          }
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes("SELECT * FROM users WHERE employee_no = $1")) {
          const match = [...users.values()].find((u) => u.employee_no === params[0]);
          return match ? { rowCount: 1, rows: [match] } : { rowCount: 0, rows: [] };
        }
        if (sql.includes("SELECT * FROM users WHERE username = $1")) {
          const match = [...users.values()].find((u) => u.username === params[0]);
          return match ? { rowCount: 1, rows: [match] } : { rowCount: 0, rows: [] };
        }
        if (sql.includes("SELECT * FROM users WHERE oidc_sub = $1 AND username <> $2")) {
          const match = [...users.values()].find(
            (u) => u.oidc_sub === params[0] && u.username !== params[1],
          );
          return match ? { rowCount: 1, rows: [match] } : { rowCount: 0, rows: [] };
        }
        if (sql.includes("SELECT id FROM users WHERE username = $1")) {
          const match = [...users.values()].find((u) => u.username === params[0]);
          return match ? { rowCount: 1, rows: [{ id: match.id }] } : { rowCount: 0, rows: [] };
        }
        if (sql.includes("UPDATE users") && !sql.includes("employee_no = NULL")) {
          const row = users.get(String(params[0]))!;
          row.display_name = params[1] ?? row.display_name;
          row.email = params[2] ?? row.email;
          row.department = params[3] ?? row.department;
          row.department_id = params[4] ?? row.department_id;
          row.leader = params[5] ?? row.leader;
          row.oidc_sub = params[6];
          return { rowCount: 1, rows: [row] };
        }
        if (sql.includes("UPDATE users") && sql.includes("employee_no = NULL")) {
          const row = users.get(String(params[0]))!;
          row.display_name = params[1] ?? row.display_name;
          row.email = params[2] ?? row.email;
          row.department = params[3] ?? row.department;
          row.department_id = params[4] ?? row.department_id;
          row.leader = params[5] ?? row.leader;
          row.oidc_sub = params[6];
          row.employee_no = null;
          row.role = "admin";
          row.is_platform_admin = true;
          return { rowCount: 1, rows: [row] };
        }
        if (sql.includes("INSERT INTO users")) {
          const created = {
            id: params[0],
            username: params[1],
            employee_no: params[2],
            display_name: params[3],
            email: params[4],
            department: params[5],
            department_id: params[6],
            leader: params[7],
            role: params[8],
            is_platform_admin: params[9],
            disabled: false,
            password_hash: null,
            oidc_sub: params[10],
            auth_source: "wec_work",
            last_login_at: new Date(),
            created_at: new Date(),
            updated_at: new Date(),
          };
          users.set(String(params[0]), created);
          return { rowCount: 1, rows: [created] };
        }
        return { rowCount: 0, rows: [] };
      }),
    } as unknown as PostgresService;

    const settings = { get: jest.fn(async () => currentConfig) } as unknown as SettingsService;
    const auth = {
      createSession: jest.fn().mockResolvedValue({
        sessionId: "ses_admin_1",
        token: "tok_admin_1",
        ttlSeconds: 28800,
        expiresAt: new Date(Date.now() + 28800_000).toISOString(),
      }),
    } as unknown as AuthService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuthAuditService;
    const service = new OidcService(db, settings, auth, audit);

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return new Response(
          JSON.stringify({
            issuer: ISSUER,
            authorization_endpoint: `${ISSUER}/authorize`,
            token_endpoint: `${ISSUER}/token`,
            jwks_uri: `${ISSUER}/jwks.json`,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/jwks.json")) {
        return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
      }
      return new Response(JSON.stringify({ id_token: issuedIdToken, access_token: "a" }), { status: 200 });
    }) as typeof fetch;

    // Case 1: Built-in local admin logs in via account_type="system_admin" WITHOUT profile/preferred_username or employee_no
    const s1 = await service.startAuthorization("/dashboard", { ipAddress: null, userAgent: null });
    const u1 = new URL(s1.authorizeUrl);
    issuedIdToken = await new SignJWT({
      sub: "u:1",
      nonce: u1.searchParams.get("nonce")!,
      account_type: "system_admin",
      amr: ["pwd"],
    })
      .setProtectedHeader({ alg: "RS256", kid: "k-admin" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key.privateKey);
    const r1 = await service.handleCallback({
      code: "c-admin-link",
      state: u1.searchParams.get("state")!,
      browserNonce: s1.browserNonce,
      meta: { ipAddress: null, userAgent: null },
    });
    expect(users.size).toBe(1);
    expect(r1.user.id).toBe("usr_local_admin");
    expect(r1.user.username).toBe("admin");
    expect(r1.user.employeeNo).toBeNull();
    expect(r1.user.displayName).toBe("系统管理员");
    expect(r1.user.role).toBe("admin");
    expect(r1.user.isPlatformAdmin).toBe(true);

    // Case 2: Bare preferred_username="admin" WITHOUT account_type="system_admin" is DENIED (closes privilege escalation)
    for (const payload of [
      { preferred_username: "admin", name: "admin" },
      { preferred_username: "admin", account_type: "user", name: "admin" },
      { preferred_username: "tutorial", name: "tutorial" },
    ]) {
      const sBad = await service.startAuthorization("/dashboard", { ipAddress: null, userAgent: null });
      const uBad = new URL(sBad.authorizeUrl);
      issuedIdToken = await new SignJWT({
        sub: "u:9",
        nonce: uBad.searchParams.get("nonce")!,
        ...payload,
      })
        .setProtectedHeader({ alg: "RS256", kid: "k-admin" })
        .setIssuer(ISSUER)
        .setAudience(CLIENT_ID)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(key.privateKey);
      await expect(
        service.handleCallback({
          code: "c-bad",
          state: uBad.searchParams.get("state")!,
          browserNonce: sBad.browserNonce,
          meta: { ipAddress: null, userAgent: null },
        }),
      ).rejects.toThrow("没有 OA 工号");
    }

    // Case 3: Clean database with allowJit=true creates sole 'admin' via account_type="system_admin"
    users.clear();
    currentConfig = baseConfig({ adminEmployeeNos: [], allowJit: true, requireEmployeeNo: true });
    const s3 = await service.startAuthorization("/dashboard", { ipAddress: null, userAgent: null });
    const u3 = new URL(s3.authorizeUrl);
    issuedIdToken = await new SignJWT({
      sub: "u:1",
      nonce: u3.searchParams.get("nonce")!,
      account_type: "system_admin",
    })
      .setProtectedHeader({ alg: "RS256", kid: "k-admin" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key.privateKey);
    const r3 = await service.handleCallback({
      code: "c-admin-jit",
      state: u3.searchParams.get("state")!,
      browserNonce: s3.browserNonce,
      meta: { ipAddress: null, userAgent: null },
    });
    expect(users.size).toBe(1);
    expect(r3.user.username).toBe("admin");
    expect(r3.user.employeeNo).toBeNull();
    expect(r3.user.displayName).toBe("系统管理员");
    expect(r3.user.role).toBe("admin");
    expect(r3.user.isPlatformAdmin).toBe(true);

    // Case 4: Other local wec-work admin (account_type="local_admin", no employee_no) bypasses requireEmployeeNo,
    // maps independently by oidc_sub without taking over built-in 'admin', and reuses the same user on re-login.
    const s4a = await service.startAuthorization("/dashboard", { ipAddress: null, userAgent: null });
    const u4a = new URL(s4a.authorizeUrl);
    issuedIdToken = await new SignJWT({
      sub: "u:5",
      nonce: u4a.searchParams.get("nonce")!,
      account_type: "local_admin",
      name: "运维管理员",
      preferred_username: "ops_admin",
      amr: ["pwd"],
    })
      .setProtectedHeader({ alg: "RS256", kid: "k-admin" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key.privateKey);
    const r4a = await service.handleCallback({
      code: "c-local-admin-1",
      state: u4a.searchParams.get("state")!,
      browserNonce: s4a.browserNonce,
      meta: { ipAddress: null, userAgent: null },
    });
    expect(users.size).toBe(2);
    expect(r4a.user.username).not.toBe("admin");
    expect(r4a.user.employeeNo).toBeNull();
    expect(r4a.user.displayName).toBe("运维管理员");
    expect(r4a.user.role).toBe("user");
    expect(r4a.user.isPlatformAdmin).toBe(false);

    // Second login with same sub reuses the existing local_admin row
    const s4b = await service.startAuthorization("/dashboard", { ipAddress: null, userAgent: null });
    const u4b = new URL(s4b.authorizeUrl);
    issuedIdToken = await new SignJWT({
      sub: "u:5",
      nonce: u4b.searchParams.get("nonce")!,
      account_type: "local_admin",
      name: "运维管理员(改名)",
    })
      .setProtectedHeader({ alg: "RS256", kid: "k-admin" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key.privateKey);
    const r4b = await service.handleCallback({
      code: "c-local-admin-2",
      state: u4b.searchParams.get("state")!,
      browserNonce: s4b.browserNonce,
      meta: { ipAddress: null, userAgent: null },
    });
    expect(users.size).toBe(2);
    expect(r4b.user.id).toBe(r4a.user.id);
    expect(r4b.user.displayName).toBe("运维管理员(改名)");
    expect(r4b.user.role).toBe("user");

    // Defensive check: even if a local_admin token carries the same sub as built-in 'admin',
    // it must never bind to or take over built-in 'admin'.
    const s4c = await service.startAuthorization("/dashboard", { ipAddress: null, userAgent: null });
    const u4c = new URL(s4c.authorizeUrl);
    issuedIdToken = await new SignJWT({
      sub: "u:1",
      nonce: u4c.searchParams.get("nonce")!,
      account_type: "local_admin",
      name: "伪造同sub本地管理员",
    })
      .setProtectedHeader({ alg: "RS256", kid: "k-admin" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key.privateKey);
    const r4c = await service.handleCallback({
      code: "c-local-admin-same-sub",
      state: u4c.searchParams.get("state")!,
      browserNonce: s4c.browserNonce,
      meta: { ipAddress: null, userAgent: null },
    });
    expect(r4c.user.username).not.toBe("admin");
    expect(r4c.user.id).not.toBe(r3.user.id);
    expect(r4c.user.role).toBe("user");
    expect(r4c.user.isPlatformAdmin).toBe(false);
  });
});
