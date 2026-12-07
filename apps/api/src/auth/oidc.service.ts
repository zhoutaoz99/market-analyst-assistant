import { BadRequestException, Injectable, Logger, Optional } from "@nestjs/common";
import { createLocalJWKSet, decodeProtectedHeader, errors as joseErrors, JSONWebKeySet, jwtVerify } from "jose";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import { UpdateOidcSettingsDto } from "../settings/settings.dto";
import { DEFAULT_OIDC_BUTTON_LABEL, DEFAULT_OIDC_SCOPES, SettingsService } from "../settings/settings.service";
import { OidcSettings, OidcTokenAuthMethod } from "../settings/settings.types";
import { TenantsService } from "../tenants/tenants.service";
import { AuthAuditService } from "./auth.audit.service";
import {
  generatePkcePair,
  randomToken,
  safeCompare,
  sanitizeReturnTo,
  sealAuthSecret,
  sha256Hex,
  unsealAuthSecret,
} from "./auth.crypto";
import { AuthService } from "./auth.service";
import {
  LOCAL_ADMIN_ACCOUNT_TYPE,
  normalizeEmployeeNo,
  normalizeUsername,
  PublicUser,
  RequestMeta,
  SYSTEM_ADMIN_ACCOUNT_TYPE,
  SYSTEM_ADMIN_USERNAME,
  toPublicUser,
  UserRow,
} from "./auth.types";

const DISCOVERY_TTL_MS = 5 * 60_000;
const JWKS_TTL_MS = 5 * 60_000;
const OIDC_STATE_TTL_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const LOCALHOST_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export interface OidcDiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  jwks_uri: string;
  end_session_endpoint?: string;
  response_types_supported?: string[];
  code_challenge_methods_supported?: string[];
  id_token_signing_alg_values_supported?: string[];
  scopes_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface OidcStateRow {
  state_hash: string;
  nonce: string;
  code_verifier_enc: string;
  redirect_uri: string;
  return_to: string;
  browser_nonce_hash: string;
  expires_at: Date | string;
  consumed_at: Date | string | null;
}

export class OidcFlowError extends Error {
  constructor(
    public readonly reason: string,
    public readonly userMessage: string,
  ) {
    super(userMessage);
  }
}

export function validateOidcSettingsUpdate(
  dto: UpdateOidcSettingsDto,
  current: OidcSettings,
): OidcSettings {
  const issuer = dto.issuer.trim();
  const clientId = dto.clientId.trim();
  const isPublic = Boolean(dto.isPublic);
  const clientSecret = isPublic ? "" : dto.clientSecret?.trim() || current.clientSecret;
  const tokenEndpointAuthMethod: OidcTokenAuthMethod = isPublic
    ? "none"
    : dto.tokenEndpointAuthMethod === "client_secret_post"
      ? "client_secret_post"
      : "client_secret_basic";
  const redirectUri = dto.redirectUri.trim();
  const postLogoutRedirectUri = dto.postLogoutRedirectUri?.trim() || "";
  const scopes = normalizeScopes(dto.scopes || DEFAULT_OIDC_SCOPES, dto.enabled);
  const adminEmployeeNos = Array.from(
    new Set(
      (dto.adminEmployeeNos ?? [])
        .map((item) => item.trim().toUpperCase())
        .filter(Boolean),
    ),
  );
  const buttonLabel = dto.buttonLabel?.trim() || DEFAULT_OIDC_BUTTON_LABEL;
  const sessionTtlHours = Math.min(24, Math.max(1, Math.round(dto.sessionTtlHours || 8)));

  if (issuer) validateAbsoluteHttpUrl(issuer, "Issuer URL", false);
  if (redirectUri) validateAbsoluteHttpUrl(redirectUri, "回调地址 (redirect_uri)", true);
  if (postLogoutRedirectUri) {
    validateAbsoluteHttpUrl(postLogoutRedirectUri, "全局登出回跳地址 (post_logout_redirect_uri)", true);
  }

  if (dto.enabled) {
    if (!issuer) throw new BadRequestException("启用 wec-work 统一认证前请填写 Issuer URL");
    if (!clientId) throw new BadRequestException("启用 wec-work 统一认证前请填写 Client ID");
    if (!isPublic && !clientSecret) {
      throw new BadRequestException("Confidential Client 必须配置 Client Secret（或切换为 Public Client）");
    }
    if (!redirectUri) throw new BadRequestException("启用 wec-work 统一认证前请填写回调地址 (redirect_uri)");
  }

  if (!dto.localLoginEnabled && !dto.enabled) {
    throw new BadRequestException("关闭本地密码登录前，必须先启用 wec-work 统一认证");
  }

  return {
    enabled: Boolean(dto.enabled),
    issuer,
    clientId,
    clientSecret,
    isPublic,
    tokenEndpointAuthMethod,
    redirectUri,
    postLogoutRedirectUri,
    scopes,
    allowJit: Boolean(dto.allowJit),
    requireEmployeeNo: Boolean(dto.requireEmployeeNo),
    adminEmployeeNos,
    localLoginEnabled: Boolean(dto.localLoginEnabled),
    sessionTtlHours,
    buttonLabel,
    autoRedirect: Boolean(dto.autoRedirect),
  };
}

function normalizeScopes(raw: string, requireOpenid: boolean): string {
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of raw.replace(/,/g, " ").split(/\s+/)) {
    const cleaned = part.trim();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      tokens.push(cleaned);
    }
  }
  if (requireOpenid && !seen.has("openid")) {
    throw new BadRequestException("Scopes 必须包含 openid");
  }
  return tokens.join(" ") || DEFAULT_OIDC_SCOPES;
}

function validateAbsoluteHttpUrl(value: string, label: string, forbidQuery: boolean): URL {
  if (value.includes("*") || /[\x00-\x20\x7f]/.test(value)) {
    throw new BadRequestException(`${label} 不能包含通配符或空白/控制字符`);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new BadRequestException(`请输入有效的 ${label}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new BadRequestException(`${label} 仅支持 HTTP/HTTPS 协议`);
  }
  if (parsed.username || parsed.password) {
    throw new BadRequestException(`${label} 不能包含内嵌认证凭据`);
  }
  if (parsed.hash) {
    throw new BadRequestException(`${label} 不能包含 # fragment`);
  }
  if (forbidQuery && parsed.search) {
    throw new BadRequestException(`${label} 必须为精确固定路径，不能包含查询参数`);
  }
  return parsed;
}

function isNonLocalhostHttp(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" && !LOCALHOST_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

@Injectable()
export class OidcService {
  private readonly logger = new Logger(OidcService.name);
  private readonly discoveryCache = new Map<string, CacheEntry<OidcDiscoveryDocument>>();
  private readonly jwksCache = new Map<string, CacheEntry<JSONWebKeySet>>();

  constructor(
    private readonly db: PostgresService,
    private readonly settings: SettingsService,
    private readonly auth: AuthService,
    private readonly audit: AuthAuditService,
    @Optional() private readonly tenants?: TenantsService,
  ) {}

  clearCaches() {
    this.discoveryCache.clear();
    this.jwksCache.clear();
  }

  async getDiscovery(issuer: string, forceRefresh = false): Promise<OidcDiscoveryDocument> {
    const now = Date.now();
    const cached = this.discoveryCache.get(issuer);
    if (!forceRefresh && cached && cached.expiresAt > now) {
      return cached.value;
    }

    const discoveryUrl = `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
    const response = await this.fetchWithTimeout(discoveryUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new OidcFlowError(
        "discovery_http_error",
        `拉取 wec-work OIDC Discovery 失败（HTTP ${response.status}）`,
      );
    }
    let doc: Partial<OidcDiscoveryDocument>;
    try {
      doc = (await response.json()) as Partial<OidcDiscoveryDocument>;
    } catch {
      throw new OidcFlowError("discovery_invalid_json", "wec-work OIDC Discovery 返回了无法解析的 JSON");
    }

    if (doc.issuer !== issuer) {
      throw new OidcFlowError(
        "issuer_mismatch",
        `Discovery 返回的 issuer（${doc.issuer ?? "空"}）与配置的 issuer（${issuer}）不一致，请检查尾部斜杠或域名`,
      );
    }
    if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
      throw new OidcFlowError(
        "discovery_incomplete",
        "Discovery 缺少必需端点（authorization_endpoint / token_endpoint / jwks_uri）",
      );
    }

    const normalized = doc as OidcDiscoveryDocument;
    this.discoveryCache.set(issuer, { value: normalized, expiresAt: now + DISCOVERY_TTL_MS });
    return normalized;
  }

  async getJwks(jwksUri: string, forceRefresh = false): Promise<JSONWebKeySet> {
    const now = Date.now();
    const cached = this.jwksCache.get(jwksUri);
    if (!forceRefresh && cached && cached.expiresAt > now) {
      return cached.value;
    }
    const response = await this.fetchWithTimeout(jwksUri, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new OidcFlowError("jwks_http_error", `拉取 wec-work JWKS 公钥失败（HTTP ${response.status}）`);
    }
    let jwks: Partial<JSONWebKeySet>;
    try {
      jwks = (await response.json()) as Partial<JSONWebKeySet>;
    } catch {
      throw new OidcFlowError("jwks_invalid_json", "JWKS 端点返回了无法解析的 JSON");
    }
    if (!Array.isArray(jwks.keys) || jwks.keys.length === 0) {
      throw new OidcFlowError("jwks_empty", "JWKS 公钥集合为空");
    }
    const valid = jwks as JSONWebKeySet;
    this.jwksCache.set(jwksUri, { value: valid, expiresAt: now + JWKS_TTL_MS });
    return valid;
  }

  async testConnection() {
    const config = await this.settings.get("oidc");
    if (!config.issuer) {
      throw new BadRequestException("请先填写并保存 wec-work Issuer URL");
    }
    const discovery = await this.getDiscovery(config.issuer, true);
    const jwks = await this.getJwks(discovery.jwks_uri, true);
    const rsaKeys = jwks.keys.filter((k) => k.kty === "RSA");

    const warnings: string[] = [];
    if (isNonLocalhostHttp(config.issuer)) {
      warnings.push("Issuer 使用了非本地 HTTP，生产环境请切换为 HTTPS");
    }
    if (config.redirectUri && isNonLocalhostHttp(config.redirectUri)) {
      warnings.push("redirect_uri 使用了非本地 HTTP，生产环境请使用 HTTPS");
    }
    const scopes = config.scopes.split(/\s+/).filter(Boolean);
    if (config.requireEmployeeNo && !scopes.includes("employee")) {
      warnings.push("已开启强制 OA 工号，但 Scopes 中未包含 employee");
    }
    if (
      Array.isArray(discovery.code_challenge_methods_supported) &&
      !discovery.code_challenge_methods_supported.includes("S256")
    ) {
      warnings.push("Discovery 未声明支持 PKCE S256");
    }
    if (
      Array.isArray(discovery.id_token_signing_alg_values_supported) &&
      !discovery.id_token_signing_alg_values_supported.includes("RS256")
    ) {
      warnings.push("Discovery 未声明支持 RS256 签名算法");
    }

    return {
      status: "ok",
      message: `已连通 wec-work 身份中心（issuer 校验通过，发现 ${rsaKeys.length} 把 RSA 验签公钥）`,
      issuer: discovery.issuer,
      keyCount: rsaKeys.length,
      endpoints: {
        authorization: discovery.authorization_endpoint,
        token: discovery.token_endpoint,
        userinfo: discovery.userinfo_endpoint ?? null,
        jwks: discovery.jwks_uri,
        endSession: discovery.end_session_endpoint ?? null,
      },
      warnings,
    };
  }

  async startAuthorization(returnTo: string | undefined, meta: RequestMeta) {
    const config = await this.settings.get("oidc");
    this.assertOidcOperational(config);
    const discovery = await this.getDiscovery(config.issuer, false);

    const state = randomToken(32);
    const nonce = randomToken(32);
    const browserNonce = randomToken(32);
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const safeReturnTo = sanitizeReturnTo(returnTo, "/dashboard");
    const expiresAt = new Date(Date.now() + OIDC_STATE_TTL_MS);

    await this.db.query(
      `INSERT INTO oidc_auth_states
       (state_hash, nonce, code_verifier_enc, redirect_uri, return_to, browser_nonce_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        sha256Hex(state),
        nonce,
        sealAuthSecret(codeVerifier),
        config.redirectUri,
        safeReturnTo,
        sha256Hex(browserNonce),
        expiresAt.toISOString(),
      ],
    );

    const authorizeUrl = new URL(discovery.authorization_endpoint);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", config.clientId);
    authorizeUrl.searchParams.set("redirect_uri", config.redirectUri);
    authorizeUrl.searchParams.set("scope", config.scopes || DEFAULT_OIDC_SCOPES);
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("nonce", nonce);
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");

    await this.audit.record({
      eventType: "login.oidc.start",
      meta,
      detail: { issuer: config.issuer, clientId: config.clientId },
    });

    return {
      authorizeUrl: authorizeUrl.toString(),
      browserNonce,
    };
  }

  async handleCallback(params: {
    code?: string;
    state?: string;
    error?: string;
    errorDescription?: string;
    browserNonce?: string;
    meta: RequestMeta;
  }): Promise<{
    user: PublicUser;
    session: { sessionId: string; token: string; ttlSeconds: number; expiresAt: string };
    returnTo: string;
  }> {
    const config = await this.settings.get("oidc");
    this.assertOidcOperational(config);

    // 1. Validate and atomically consume state FIRST (before handling code or IdP error)
    const rawState = params.state?.trim() ?? "";
    if (!rawState || !params.browserNonce) {
      await this.audit.record({
        eventType: "login.oidc.failed",
        meta: params.meta,
        detail: { reason: "missing_state_or_tx_cookie" },
      });
      throw new OidcFlowError("missing_state", "登录状态已过期或缺少校验上下文，请重新发起登录");
    }

    const stateRes = await this.db.query<OidcStateRow>(
      `UPDATE oidc_auth_states
       SET consumed_at = now()
       WHERE state_hash = $1 AND consumed_at IS NULL AND expires_at > now()
       RETURNING *`,
      [sha256Hex(rawState)],
    );
    if (!stateRes.rowCount) {
      await this.audit.record({
        eventType: "login.oidc.failed",
        meta: params.meta,
        detail: { reason: "invalid_or_replayed_state" },
      });
      throw new OidcFlowError("invalid_state", "登录请求已过期或重复提交，请重新点击登录");
    }
    const stateRow = stateRes.rows[0];
    if (!safeCompare(sha256Hex(params.browserNonce), stateRow.browser_nonce_hash)) {
      await this.audit.record({
        eventType: "login.oidc.failed",
        meta: params.meta,
        detail: { reason: "browser_csrf_mismatch" },
      });
      throw new OidcFlowError("csrf_mismatch", "浏览器登录会话校验失败，请重新发起登录");
    }

    // 2. Check IdP error returned in callback
    if (params.error) {
      await this.audit.record({
        eventType: "login.oidc.denied",
        meta: params.meta,
        detail: { error: params.error, errorDescription: params.errorDescription ?? "" },
      });
      throw new OidcFlowError(params.error, mapOidcProviderError(params.error, params.errorDescription));
    }

    // 3. Ensure authorization code is present
    const code = params.code?.trim() ?? "";
    if (!code) {
      await this.audit.record({
        eventType: "login.oidc.failed",
        meta: params.meta,
        detail: { reason: "missing_code" },
      });
      throw new OidcFlowError("missing_code", "统一认证回调缺少授权码，请重新登录");
    }

    // 4. Exchange authorization code on backend
    const discovery = await this.getDiscovery(config.issuer, false);
    const codeVerifier = unsealAuthSecret(stateRow.code_verifier_enc);
    const tokenPayload = await this.exchangeAuthorizationCode({
      tokenEndpoint: discovery.token_endpoint,
      config,
      code,
      redirectUri: stateRow.redirect_uri,
      codeVerifier,
      meta: params.meta,
    });

    if (!tokenPayload.id_token || typeof tokenPayload.id_token !== "string") {
      await this.audit.record({
        eventType: "login.oidc.failed",
        meta: params.meta,
        detail: { reason: "missing_id_token" },
      });
      throw new OidcFlowError("missing_id_token", "身份中心未返回 ID Token，请检查 openid scope 配置");
    }

    // 5. Verify RS256 ID Token signature, iss, aud, exp/nbf, kid (with 1-time JWKS refresh), nonce
    const claims = await this.verifyIdToken({
      idToken: tokenPayload.id_token,
      jwksUri: discovery.jwks_uri,
      config,
      expectedNonce: stateRow.nonce,
      meta: params.meta,
    });

    // 6. Map account strictly by uppercase employee_no (never by email/name/preferred_username)
    const user = await this.resolveOrProvisionUser(claims, config, params.meta);

    // 6.5 Ensure personal tenant exists and redeem any pending employee_no invitations
    const ensured = this.tenants
      ? await this.tenants.ensurePersonalTenantAndRedeemInvitations(user, params.meta)
      : null;

    // 7. Create downstream local session (storing encrypted id_token for global logout hint)
    const session = await this.auth.createSession({
      user,
      authMethod: "wec_work",
      oidcSub: claims.sub,
      oidcSid: claims.sid,
      idToken: tokenPayload.id_token,
      activeTenantId: ensured?.activeTenantId ?? user.defaultTenantId,
      meta: params.meta,
    });

    await this.audit.record({
      eventType: "login.oidc.success",
      tenantId: ensured?.activeTenantId ?? null,
      userId: user.id,
      employeeNo: user.employeeNo,
      oidcSub: claims.sub,
      meta: params.meta,
      detail: { role: user.role, sid: claims.sid, amr: claims.amr },
    });

    return {
      user,
      session,
      returnTo: sanitizeReturnTo(stateRow.return_to, "/dashboard"),
    };
  }

  async buildGlobalLogoutUrl(idTokenHint: string | null): Promise<string | null> {
    const config = await this.settings.get("oidc");
    if (!config.enabled || !config.issuer) return null;
    try {
      const discovery = await this.getDiscovery(config.issuer, false);
      if (!discovery.end_session_endpoint) return null;
      const url = new URL(discovery.end_session_endpoint);
      if (idTokenHint) {
        url.searchParams.set("id_token_hint", idTokenHint);
      }
      if (config.postLogoutRedirectUri) {
        url.searchParams.set("post_logout_redirect_uri", config.postLogoutRedirectUri);
        url.searchParams.set("state", randomToken(16));
      }
      return url.toString();
    } catch (error) {
      this.logger.warn(`Unable to build wec-work global logout URL: ${String(error)}`);
      return null;
    }
  }

  private assertOidcOperational(config: OidcSettings) {
    if (!config.enabled || !config.issuer || !config.clientId || !config.redirectUri) {
      throw new OidcFlowError("oidc_not_configured", "尚未启用或完成 wec-work 统一认证配置");
    }
    if (!config.isPublic && !config.clientSecret) {
      throw new OidcFlowError("oidc_missing_secret", "wec-work 统一认证缺少 Client Secret 配置");
    }
  }

  private async exchangeAuthorizationCode(params: {
    tokenEndpoint: string;
    config: OidcSettings;
    code: string;
    redirectUri: string;
    codeVerifier: string;
    meta: RequestMeta;
  }): Promise<{ access_token?: string; id_token?: string; token_type?: string; scope?: string }> {
    const form = new URLSearchParams();
    form.set("grant_type", "authorization_code");
    form.set("code", params.code);
    form.set("redirect_uri", params.redirectUri);
    form.set("code_verifier", params.codeVerifier);

    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    };

    if (params.config.isPublic || params.config.tokenEndpointAuthMethod === "none") {
      form.set("client_id", params.config.clientId);
    } else if (params.config.tokenEndpointAuthMethod === "client_secret_post") {
      form.set("client_id", params.config.clientId);
      form.set("client_secret", params.config.clientSecret);
    } else {
      // RFC 6749 §2.3.1 client_secret_basic
      const credentials = `${encodeURIComponent(params.config.clientId)}:${encodeURIComponent(params.config.clientSecret)}`;
      headers.Authorization = `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`;
    }

    const response = await this.fetchWithTimeout(params.tokenEndpoint, {
      method: "POST",
      headers,
      body: form.toString(),
    });

    const bodyText = await response.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
    } catch {
      parsed = {};
    }

    if (!response.ok) {
      const oauthError = typeof parsed.error === "string" ? parsed.error : `http_${response.status}`;
      const oauthDesc = typeof parsed.error_description === "string" ? parsed.error_description : "";
      await this.audit.record({
        eventType: "login.oidc.failed",
        meta: params.meta,
        detail: { reason: "token_exchange_failed", oauthError, status: response.status },
      });
      throw new OidcFlowError(oauthError, mapTokenExchangeError(oauthError, oauthDesc));
    }

    return parsed as { access_token?: string; id_token?: string; token_type?: string; scope?: string };
  }

  private async verifyIdToken(params: {
    idToken: string;
    jwksUri: string;
    config: OidcSettings;
    expectedNonce: string;
    meta: RequestMeta;
  }): Promise<{
    sub: string;
    employeeNo: string | null;
    accountType: string | null;
    name: string | null;
    email: string | null;
    department: string | null;
    departmentId: string | null;
    leader: string | null;
    sid: string | null;
    amr: string[];
  }> {
    let header: { alg?: string; kid?: string };
    try {
      header = decodeProtectedHeader(params.idToken);
    } catch {
      await this.audit.record({
        eventType: "login.oidc.failed",
        meta: params.meta,
        detail: { reason: "malformed_id_token_header" },
      });
      throw new OidcFlowError("invalid_id_token", "ID Token 格式无效");
    }

    if (header.alg !== "RS256") {
      await this.audit.record({
        eventType: "login.oidc.failed",
        meta: params.meta,
        detail: { reason: "unsupported_jwt_alg", alg: header.alg ?? "missing" },
      });
      throw new OidcFlowError("invalid_alg", "拒绝不受信任的 ID Token 签名算法");
    }

    const verifyWithJwks = async (forceRefresh: boolean) => {
      const jwks = await this.getJwks(params.jwksUri, forceRefresh);
      const keySet = createLocalJWKSet(jwks);
      return jwtVerify(params.idToken, keySet, {
        issuer: params.config.issuer,
        audience: params.config.clientId,
        algorithms: ["RS256"],
        clockTolerance: 60,
      });
    };

    let verifiedPayload: Record<string, unknown>;
    try {
      const result = await verifyWithJwks(false);
      verifiedPayload = result.payload as Record<string, unknown>;
    } catch (error) {
      if (error instanceof joseErrors.JWKSNoMatchingKey) {
        try {
          const retried = await verifyWithJwks(true);
          verifiedPayload = retried.payload as Record<string, unknown>;
        } catch (retryError) {
          await this.audit.record({
            eventType: "login.oidc.failed",
            meta: params.meta,
            detail: { reason: "id_token_verify_failed_after_jwks_refresh", code: errorCode(retryError) },
          });
          throw new OidcFlowError("id_token_invalid", "ID Token 签名校验失败，请联系管理员检查身份中心密钥配置");
        }
      } else {
        await this.audit.record({
          eventType: "login.oidc.failed",
          meta: params.meta,
          detail: { reason: "id_token_verify_failed", code: errorCode(error) },
        });
        throw new OidcFlowError("id_token_invalid", "ID Token 校验失败（签名、签发者、受众或有效期无效）");
      }
    }

    // OIDC Core §3.1.3.7: if multiple audiences exist, azp must equal client_id
    const aud = verifiedPayload.aud;
    if (Array.isArray(aud) && aud.length > 1 && verifiedPayload.azp !== params.config.clientId) {
      await this.audit.record({
        eventType: "login.oidc.failed",
        meta: params.meta,
        detail: { reason: "azp_mismatch" },
      });
      throw new OidcFlowError("azp_mismatch", "ID Token 的授权方 (azp) 与当前应用不匹配");
    }

    const tokenNonce = typeof verifiedPayload.nonce === "string" ? verifiedPayload.nonce : "";
    if (!tokenNonce || !safeCompare(tokenNonce, params.expectedNonce)) {
      await this.audit.record({
        eventType: "login.oidc.failed",
        meta: params.meta,
        detail: { reason: "nonce_mismatch" },
      });
      throw new OidcFlowError("nonce_mismatch", "ID Token 防重放校验 (nonce) 失败，请重新登录");
    }

    const sub = typeof verifiedPayload.sub === "string" ? verifiedPayload.sub.trim() : "";
    if (!sub) {
      await this.audit.record({
        eventType: "login.oidc.failed",
        meta: params.meta,
        detail: { reason: "missing_sub" },
      });
      throw new OidcFlowError("missing_sub", "ID Token 缺少 sub 用户标识");
    }

    return {
      sub,
      employeeNo: normalizeEmployeeNo(
        typeof verifiedPayload.employee_no === "string" ? verifiedPayload.employee_no : null,
      ),
      accountType: cleanOptionalString(verifiedPayload.account_type),
      name: cleanOptionalString(verifiedPayload.name),
      email: cleanOptionalString(verifiedPayload.email),
      department: cleanOptionalString(verifiedPayload.department),
      departmentId: cleanOptionalString(verifiedPayload.department_id),
      leader: cleanOptionalString(verifiedPayload.leader),
      sid: cleanOptionalString(verifiedPayload.sid),
      amr: Array.isArray(verifiedPayload.amr)
        ? verifiedPayload.amr.filter((item): item is string => typeof item === "string")
        : [],
    };
  }

  private async resolveOrProvisionUser(
    claims: {
      sub: string;
      employeeNo: string | null;
      accountType: string | null;
      name: string | null;
      email: string | null;
      department: string | null;
      departmentId: string | null;
      leader: string | null;
    },
    config: OidcSettings,
    meta: RequestMeta,
  ): Promise<PublicUser> {
    // Only trust IdP-signed account_type claims (never preferred_username):
    // - account_type='system_admin' maps 1-to-1 to the sole built-in 'admin' account.
    // - account_type='local_admin' exempts other local wec-work admins from requireEmployeeNo and maps by oidc_sub.
    const isSystemAdminLogin =
      !claims.employeeNo && claims.accountType === SYSTEM_ADMIN_ACCOUNT_TYPE;
    const isLocalAdminLogin =
      !claims.employeeNo && claims.accountType === LOCAL_ADMIN_ACCOUNT_TYPE;

    if (!claims.employeeNo && config.requireEmployeeNo && !isSystemAdminLogin && !isLocalAdminLogin) {
      await this.audit.record({
        eventType: "login.oidc.denied",
        oidcSub: claims.sub,
        meta,
        detail: { reason: "missing_employee_no" },
      });
      throw new OidcFlowError("missing_employee_no", "该账号没有 OA 工号，无法登录");
    }

    // System admin maps strictly to the sole built-in 'admin' account; OA users map strictly by employee_no;
    // local_admin (or when requireEmployeeNo is disabled) maps by oidc_sub while never binding to built-in 'admin'.
    let existing: UserRow | null = null;
    if (isSystemAdminLogin) {
      const res = await this.db.query<UserRow>(
        "SELECT * FROM users WHERE username = $1 LIMIT 1",
        [SYSTEM_ADMIN_USERNAME],
      );
      existing = res.rows[0] ?? null;
    } else if (claims.employeeNo) {
      const res = await this.db.query<UserRow>(
        "SELECT * FROM users WHERE employee_no = $1 LIMIT 1",
        [claims.employeeNo],
      );
      existing = res.rows[0] ?? null;
    } else {
      const res = await this.db.query<UserRow>(
        "SELECT * FROM users WHERE oidc_sub = $1 AND username <> $2 LIMIT 1",
        [claims.sub, SYSTEM_ADMIN_USERNAME],
      );
      existing = res.rows[0] ?? null;
    }

    if (!existing) {
      if (!config.allowJit) {
        await this.audit.record({
          eventType: "login.oidc.denied",
          employeeNo: claims.employeeNo,
          oidcSub: claims.sub,
          meta,
          detail: { reason: "jit_disabled" },
        });
        throw new OidcFlowError("account_not_provisioned", "账号未开通，请联系管理员");
      }

      const role =
        isSystemAdminLogin || (claims.employeeNo && config.adminEmployeeNos.includes(claims.employeeNo))
          ? "admin"
          : "user";
      const id = createId("usr");
      const username = isSystemAdminLogin
        ? SYSTEM_ADMIN_USERNAME
        : await this.allocateUniqueUsername(claims.employeeNo ?? claims.sub);
      const displayName =
        isSystemAdminLogin && (!claims.name || claims.name.toLowerCase() === SYSTEM_ADMIN_USERNAME)
          ? "系统管理员"
          : claims.name || claims.employeeNo || username;

      const created = await this.db.query<UserRow>(
        `INSERT INTO users
         (id, username, employee_no, display_name, email, department, department_id, leader,
          role, is_platform_admin, disabled, oidc_sub, auth_source, last_login_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, FALSE, $11, 'wec_work', now())
         RETURNING *`,
        [
          id,
          username,
          isSystemAdminLogin ? null : claims.employeeNo,
          displayName,
          claims.email,
          claims.department,
          claims.departmentId,
          claims.leader,
          role,
          role === "admin",
          claims.sub,
        ],
      );
      const user = toPublicUser(created.rows[0]);
      await this.audit.record({
        eventType: "user.jit_created",
        userId: user.id,
        employeeNo: user.employeeNo,
        oidcSub: claims.sub,
        meta,
        detail: { role: user.role, department: user.department },
      });
      return user;
    }

    if (existing.disabled) {
      await this.audit.record({
        eventType: "login.oidc.denied",
        userId: existing.id,
        employeeNo: existing.employee_no,
        oidcSub: claims.sub,
        meta,
        detail: { reason: "user_disabled" },
      });
      throw new OidcFlowError("user_disabled", "账号已停用，请联系管理员");
    }

    const syncedDisplayName =
      isSystemAdminLogin &&
      existing.display_name &&
      claims.name &&
      claims.name.toLowerCase() === SYSTEM_ADMIN_USERNAME
        ? existing.display_name
        : claims.name;

    // Sync non-authoritative profile attributes; enforce system-admin invariant (no employee_no) for 'admin'
    const updated = isSystemAdminLogin
      ? await this.db.query<UserRow>(
          `UPDATE users
           SET display_name = COALESCE($2, display_name),
               email = COALESCE($3, email),
               department = COALESCE($4, department),
               department_id = COALESCE($5, department_id),
               leader = COALESCE($6, leader),
               oidc_sub = $7,
               employee_no = NULL,
               role = 'admin',
               is_platform_admin = TRUE,
               last_login_at = now(),
               updated_at = now()
           WHERE id = $1
           RETURNING *`,
          [
            existing.id,
            syncedDisplayName,
            claims.email,
            claims.department,
            claims.departmentId,
            claims.leader,
            claims.sub,
          ],
        )
      : await this.db.query<UserRow>(
          `UPDATE users
           SET display_name = COALESCE($2, display_name),
               email = COALESCE($3, email),
               department = COALESCE($4, department),
               department_id = COALESCE($5, department_id),
               leader = COALESCE($6, leader),
               oidc_sub = $7,
               last_login_at = now(),
               updated_at = now()
           WHERE id = $1
           RETURNING *`,
          [
            existing.id,
            claims.name,
            claims.email,
            claims.department,
            claims.departmentId,
            claims.leader,
            claims.sub,
          ],
        );
    return toPublicUser(updated.rows[0] ?? existing);
  }

  private async allocateUniqueUsername(seed: string): Promise<string> {
    const cleaned = normalizeUsername(seed).replace(/[^a-z0-9._-]/g, "");
    const base = /^[a-z0-9]/.test(cleaned) && cleaned.length >= 2
      ? cleaned.slice(0, 48)
      : `u_${sha256Hex(seed).slice(0, 10)}`;

    if (base !== SYSTEM_ADMIN_USERNAME) {
      const check = await this.db.query<{ id: string }>(
        "SELECT id FROM users WHERE username = $1 LIMIT 1",
        [base],
      );
      if (!check.rowCount) return base;
    }
    return `${base.slice(0, 40)}_${randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6)}`;
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
    } catch (error) {
      const msg = error instanceof Error && error.name === "AbortError"
        ? "连接 wec-work 身份中心超时"
        : "无法连接 wec-work 身份中心，请检查网络或 Issuer 地址";
      throw new OidcFlowError("network_error", msg);
    } finally {
      clearTimeout(timer);
    }
  }
}

function cleanOptionalString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && typeof (error as { code: unknown }).code === "string") {
    return (error as { code: string }).code;
  }
  return error instanceof Error ? error.name : "unknown";
}

function mapOidcProviderError(error: string, description?: string): string {
  switch (error) {
    case "access_denied":
      return "wec-work 拒绝了本次登录（可能不在应用可见范围、账号停用或缺少 OA 工号），请联系管理员";
    case "login_required":
      return "wec-work 登录会话已过期，请重新登录";
    case "unauthorized_client":
      return "当前应用在 wec-work 中已被禁用或未获授权，请联系管理员";
    case "invalid_scope":
      return "wec-work 拒绝了请求的 Scope，请管理员核对 Client 允许范围";
    default:
      return description ? `wec-work 登录失败：${description.slice(0, 160)}` : `wec-work 登录失败（${error}）`;
  }
}

function mapTokenExchangeError(error: string, description?: string): string {
  switch (error) {
    case "invalid_client":
      return "Client 凭证校验失败，请管理员核对 Client ID 与 Client Secret";
    case "invalid_grant":
      return "授权码已过期、已使用或回调地址不一致，请重新登录";
    case "invalid_scope":
      return "请求的 Scope 未获授权，请管理员检查配置";
    default:
      return description ? `令牌兑换失败：${description.slice(0, 160)}` : `令牌兑换失败（${error}）`;
  }
}
