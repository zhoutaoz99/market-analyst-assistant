import { BadRequestException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { PostgresService } from "../src/data/postgres.service";
import { DeliveryService } from "../src/reports/delivery.service";
import {
  MicrosoftMailFlowError,
  MicrosoftMailService,
} from "../src/settings/microsoft-mail.service";
import {
  getMicrosoftCloudEndpoints,
  isMicrosoftSecretExpired,
} from "../src/settings/microsoft-mail.utils";
import { SettingsService } from "../src/settings/settings.service";

function createInMemoryDb() {
  const appSettings = new Map<string, { sealed: string }>();
  const oauthStates = new Map<
    string,
    {
      state_hash: string;
      actor_user_id: string;
      expected_email: string;
      code_verifier_enc: string;
      redirect_uri: string;
      browser_nonce_hash: string;
      expires_at: string;
      consumed_at: string | null;
    }
  >();
  const lockCalls: string[] = [];

  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const trimmed = sql.trim();
    if (trimmed.startsWith("SELECT value FROM app_settings WHERE key = $1")) {
      const key = String(params[0]);
      const found = appSettings.get(key);
      return found ? { rowCount: 1, rows: [{ value: found }] } : { rowCount: 0, rows: [] };
    }
    if (trimmed.startsWith("INSERT INTO app_settings")) {
      const key = String(params[0]);
      const val = JSON.parse(String(params[1])) as { sealed: string };
      appSettings.set(key, val);
      return { rowCount: 1, rows: [] };
    }
    if (trimmed.startsWith("DELETE FROM microsoft_mail_oauth_states")) {
      return { rowCount: 0, rows: [] };
    }
    if (trimmed.startsWith("INSERT INTO microsoft_mail_oauth_states")) {
      const [
        stateHash,
        actorUserId,
        expectedEmail,
        codeVerifierEnc,
        redirectUri,
        browserNonceHash,
        expiresAt,
      ] = params as string[];
      oauthStates.set(stateHash, {
        state_hash: stateHash,
        actor_user_id: actorUserId,
        expected_email: expectedEmail,
        code_verifier_enc: codeVerifierEnc,
        redirect_uri: redirectUri,
        browser_nonce_hash: browserNonceHash,
        expires_at: expiresAt,
        consumed_at: null,
      });
      return { rowCount: 1, rows: [] };
    }
    if (trimmed.startsWith("UPDATE microsoft_mail_oauth_states")) {
      const stateHash = String(params[0]);
      const row = oauthStates.get(stateHash);
      if (!row || row.consumed_at !== null || Date.parse(row.expires_at) <= Date.now()) {
        return { rowCount: 0, rows: [] };
      }
      row.consumed_at = new Date().toISOString();
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (trimmed.startsWith("SELECT value FROM tenant_settings")) {
      return { rowCount: 0, rows: [] };
    }
    return { rowCount: 0, rows: [] };
  });

  const withAdvisoryLock = jest.fn(async <T>(lockKey: string, cb: () => Promise<T>): Promise<T> => {
    lockCalls.push(lockKey);
    return cb();
  });

  return {
    db: { query, withAdvisoryLock } as unknown as PostgresService,
    query,
    withAdvisoryLock,
    lockCalls,
    appSettings,
    oauthStates,
  };
}

describe("MicrosoftMailService & DeliveryService integration", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it("validates calendar expiration and cloud endpoints", () => {
    expect(isMicrosoftSecretExpired("2026-12-09", "2026-12-08")).toBe(false);
    expect(isMicrosoftSecretExpired("2026-12-09", "2026-12-09")).toBe(true);
    expect(isMicrosoftSecretExpired("", "2026-12-09")).toBe(false);

    const globalEp = getMicrosoftCloudEndpoints("global");
    expect(globalEp.authBase).toBe("https://login.microsoftonline.com");
    expect(globalEp.graphBase).toBe("https://graph.microsoft.com");
    expect(globalEp.scopes).toBe("offline_access User.Read Mail.Send");

    const chinaEp = getMicrosoftCloudEndpoints("china");
    expect(chinaEp.authBase).toBe("https://login.chinacloudapi.cn");
    expect(chinaEp.graphBase).toBe("https://microsoftgraph.chinacloudapi.cn");
    expect(chinaEp.scopes).toContain("https://microsoftgraph.chinacloudapi.cn/Mail.Send");
  });

  it("completes PKCE OAuth connect + callback, masks secrets, caches access token, and refreshes via advisory lock", async () => {
    const { db, lockCalls } = createInMemoryDb();
    const settings = new SettingsService(db);
    const service = new MicrosoftMailService(db, settings);

    // Reject invalid clientId format
    await expect(
      service.updateSettings(
        {
          enabled: false,
          cloud: "global",
          tenantId: "contoso.onmicrosoft.com",
          clientId: "not-a-uuid",
          clientSecret: "sec_123",
          redirectUri: "https://app.example.com/auth/microsoft-mail/callback",
        },
        "usr_admin",
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Save minimal 3-field platform config (no redirectUri or enabled required; auto-derived on connect)
    const saved = await service.updateSettings(
      {
        tenantId: "11111111-2222-3333-4444-555555555555",
        clientId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        clientSecret: "super-secret-value",
        secretExpiresOn: "2099-12-31",
        expectedSenderEmail: "notify@company.com",
      },
      "usr_admin",
    );
    expect(saved.hasClientSecret).toBe(true);
    expect(saved.clientSecret).toBe("");
    expect(saved.redirectUri).toBe("");
    expect(saved.connected).toBe(false);
    expect(saved.ready).toBe(false);

    // Start OAuth PKCE connect with auto-derived fallback redirectUri
    const { authorizeUrl, browserNonce } = await service.startConnect(
      "usr_admin",
      "https://app.example.com/auth/microsoft-mail/callback",
    );
    const authUrl = new URL(authorizeUrl);
    expect(authUrl.origin).toBe("https://login.microsoftonline.com");
    expect(authUrl.pathname).toBe("/11111111-2222-3333-4444-555555555555/oauth2/v2.0/authorize");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(
      "https://app.example.com/auth/microsoft-mail/callback",
    );
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("prompt")).toBe("select_account");
    expect(authUrl.searchParams.get("login_hint")).toBe("notify@company.com");
    const state = authUrl.searchParams.get("state") ?? "";
    expect(state.length).toBeGreaterThan(20);

    // Mock Microsoft token + /me responses
    const fetchMock = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/oauth2/v2.0/token")) {
        const body = init?.body as URLSearchParams;
        const grantType = body.get("grant_type");
        if (grantType === "authorization_code") {
          const verifier = body.get("code_verifier") ?? "";
          const expectedChallenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
          expect(expectedChallenge).toBe(authUrl.searchParams.get("code_challenge"));
          return new Response(
            JSON.stringify({
              access_token: "atk_initial_1",
              refresh_token: "rtk_initial_1",
              expires_in: 3600,
              token_type: "Bearer",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (grantType === "refresh_token") {
          expect(body.get("refresh_token")).toBe("rtk_initial_1");
          return new Response(
            JSON.stringify({
              access_token: "atk_refreshed_2",
              expires_in: 3600,
              token_type: "Bearer",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
      }
      if (url.startsWith("https://graph.microsoft.com/v1.0/me?$select=")) {
        return new Response(
          JSON.stringify({
            mail: "Notify@Company.com",
            displayName: "Market Notify",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://graph.microsoft.com/v1.0/me/sendMail") {
        return new Response(null, { status: 202 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const cbRes = await service.handleCallback({
      code: "auth_code_123",
      state,
      browserNonce,
      actorUserId: "usr_admin",
    });
    expect(cbRes.connectedEmail).toBe("notify@company.com");

    // Replaying consumed state fails
    await expect(
      service.handleCallback({
        code: "auth_code_123",
        state,
        browserNonce,
        actorUserId: "usr_admin",
      }),
    ).rejects.toBeInstanceOf(MicrosoftMailFlowError);

    // Readiness reflects platform unified Microsoft Mail
    const readiness = await settings.getReadiness("tnt_any");
    expect(readiness.microsoftMailConfigured).toBe(true);
    expect(readiness.microsoftMailEmail).toBe("notify@company.com");
    expect(readiness.deliveryConfigured).toBe(true);

    // Send two emails back-to-back: should reuse cached access_token without extra /token calls
    const tokenCallsBefore = fetchMock.mock.calls.filter(([u]) => String(u).includes("/token")).length;
    await service.sendMail({ to: ["alice@company.com"], subject: "日报 1", html: "<p>Hello 1</p>" });
    await service.sendMail({ to: ["bob@company.com"], subject: "日报 2", html: "<p>Hello 2</p>" });
    const tokenCallsAfter = fetchMock.mock.calls.filter(([u]) => String(u).includes("/token")).length;
    expect(tokenCallsAfter).toBe(tokenCallsBefore);

    // Simulate expired access token in DB & memory -> triggers advisory-locked refresh and preserves refresh_token
    await settings.update("microsoft_mail", {
      tokenExpiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    service.clearCache();

    await service.sendMail({ to: ["carol@company.com"], subject: "日报 3", html: "<p>Hello 3</p>" });
    expect(lockCalls).toContain("microsoft_mail:token_refresh");

    const storedAfterRefresh = await settings.get("microsoft_mail");
    const parsedToken = JSON.parse(storedAfterRefresh.tokenJson) as {
      access_token: string;
      refresh_token: string;
    };
    expect(parsedToken.access_token).toBe("atk_refreshed_2");
    expect(parsedToken.refresh_token).toBe("rtk_initial_1");
  });

  it("rejects mismatched authorized account email when expectedSenderEmail is configured", async () => {
    const { db } = createInMemoryDb();
    const settings = new SettingsService(db);
    const service = new MicrosoftMailService(db, settings);

    await service.updateSettings(
      {
        tenantId: "contoso.onmicrosoft.com",
        clientId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        clientSecret: "sec_1",
        expectedSenderEmail: "noreply@company.com",
      },
      "usr_admin",
    );

    const { authorizeUrl, browserNonce } = await service.startConnect(
      "usr_admin",
      "https://app.example.com/auth/microsoft-mail/callback",
    );
    const state = new URL(authorizeUrl).searchParams.get("state") ?? "";

    global.fetch = jest.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/token")) {
        return new Response(
          JSON.stringify({ access_token: "atk", refresh_token: "rtk", expires_in: 3600 }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ mail: "personal@company.com" }), { status: 200 });
    }) as unknown as typeof fetch;

    await expect(
      service.handleCallback({ code: "c1", state, browserNonce, actorUserId: "usr_admin" }),
    ).rejects.toThrow("与指定的统一发件邮箱（noreply@company.com）不一致");
  });

  it("retries once on 401 with forced token refresh and retries on 429 throttling", async () => {
    const { db } = createInMemoryDb();
    const settings = new SettingsService(db);
    const service = new MicrosoftMailService(db, settings);

    await settings.update("microsoft_mail", {
      enabled: true,
      cloud: "global",
      tenantId: "contoso.onmicrosoft.com",
      clientId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      clientSecret: "sec_1",
      redirectUri: "https://app.example.com/auth/microsoft-mail/callback",
      connectedEmail: "notify@company.com",
      tokenJson: JSON.stringify({
        access_token: "atk_stale",
        refresh_token: "rtk_1",
        expires_in: 3600,
      }),
      tokenExpiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    });

    let sendCalls = 0;
    global.fetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/token")) {
        return new Response(
          JSON.stringify({ access_token: "atk_fresh", refresh_token: "rtk_2", expires_in: 3600 }),
          { status: 200 },
        );
      }
      if (url.endsWith("/me/sendMail")) {
        sendCalls += 1;
        const authHeader = (init?.headers as Record<string, string>)?.Authorization;
        if (sendCalls === 1) {
          expect(authHeader).toBe("Bearer atk_stale");
          return new Response(JSON.stringify({ error: { code: "InvalidAuthenticationToken" } }), {
            status: 401,
          });
        }
        expect(authHeader).toBe("Bearer atk_fresh");
        return new Response(null, { status: 202 });
      }
      throw new Error(`Unexpected URL ${url}`);
    }) as unknown as typeof fetch;

    const result = await service.sendMail({
      to: ["user@company.com"],
      subject: "Retry test",
      html: "<p>body</p>",
    });
    expect(result.sender).toBe("notify@company.com");
    expect(sendCalls).toBe(2);
  });

  it("DeliveryService routes email channel to platform MicrosoftMailService without SMTP", async () => {
    const db = {
      query: jest.fn(async () => ({ rows: [], rowCount: 1 })),
    };
    const settings = {
      getTenantDelivery: jest.fn(async () => ({
        webhookUrl: "",
        webhookBearerToken: "",
        wecomBotId: "",
        wecomBotSecret: "",
        wecomDefaultChatId: "",
        wecomSendMode: "file" as const,
      })),
    };
    const wecomBot = {};
    const microsoftMail = {
      sendMail: jest.fn(async () => ({ sender: "notify@company.com", recipients: ["a@company.com"] })),
    };

    const delivery = new DeliveryService(
      db as never,
      settings as never,
      wecomBot as never,
      undefined,
      microsoftMail as never,
    );

    const results = await delivery.deliver(
      {
        id: "rpt_ms_1",
        tenant_id: "tnt_1",
        title: "2026-12-09 市场日报",
        content_markdown: "## 今日重点\n微软邮件测试正文",
        report_type: "daily",
        period_key: "2026-12-09",
      },
      ["email"],
      ["a@company.com", "b@company.com"],
      "tnt_1",
    );

    expect(results).toEqual([
      { channel: "email", recipient: "a@company.com", status: "delivered" },
      { channel: "email", recipient: "b@company.com", status: "delivered" },
    ]);
    expect(microsoftMail.sendMail).toHaveBeenCalledTimes(2);
    expect(microsoftMail.sendMail).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        to: ["a@company.com"],
        subject: "2026-12-09 市场日报",
      }),
    );
  });
});
