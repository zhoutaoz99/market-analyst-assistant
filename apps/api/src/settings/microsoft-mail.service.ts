import { BadRequestException, Injectable, Logger, Optional } from "@nestjs/common";
import { AuthAuditService } from "../auth/auth.audit.service";
import {
  generatePkcePair,
  randomToken,
  safeCompare,
  sealAuthSecret,
  sha256Hex,
  unsealAuthSecret,
} from "../auth/auth.crypto";
import { PublicUser, RequestMeta } from "../auth/auth.types";
import { PostgresService } from "../data/postgres.service";
import {
  buildMicrosoftMailChannelSummary,
  buildMicrosoftMailPublicView,
  getMicrosoftCloudEndpoints,
  isMicrosoftMailConfigured,
  isMicrosoftSecretExpired,
  parseStoredMicrosoftToken,
  StoredMicrosoftMailToken,
} from "./microsoft-mail.utils";
import { UpdateMicrosoftMailSettingsDto } from "./settings.dto";
import { SettingsService } from "./settings.service";
import {
  MicrosoftMailChannelSummary,
  MicrosoftMailCloud,
  MicrosoftMailPublicView,
  MicrosoftMailSettings,
} from "./settings.types";

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
const HTTP_TIMEOUT_MS = 30_000;
const ADVISORY_LOCK_KEY = "microsoft_mail:token_refresh";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT_ID_REGEX = /^[A-Za-z0-9.-]+$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface OAuthStateRow {
  state_hash: string;
  actor_user_id: string;
  expected_email: string;
  code_verifier_enc: string;
  redirect_uri: string;
  browser_nonce_hash: string;
  expires_at: string;
  consumed_at: string | null;
}

interface MicrosoftTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number | string;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface MicrosoftMeResponse {
  mail?: string | null;
  userPrincipalName?: string | null;
  displayName?: string | null;
}

interface CachedAccessToken {
  accessToken: string;
  expiresAtMs: number;
  connectedEmail: string;
  tokenExpiresAt: string;
  cloud: MicrosoftMailCloud;
}

export class MicrosoftMailFlowError extends Error {
  constructor(
    public readonly userMessage: string,
    public readonly code = "MS_MAIL_OAUTH_ERROR",
  ) {
    super(userMessage);
    this.name = "MicrosoftMailFlowError";
  }
}

export interface SendMicrosoftMailInput {
  to: string[];
  subject: string;
  html: string;
  replyTo?: string[];
}

@Injectable()
export class MicrosoftMailService {
  private readonly logger = new Logger(MicrosoftMailService.name);
  private tokenCache: CachedAccessToken | null = null;
  private refreshInFlight: Promise<{
    accessToken: string;
    senderEmail: string;
    graphBase: string;
    saveToSentItems: boolean;
  }> | null = null;

  constructor(
    private readonly db: PostgresService,
    private readonly settings: SettingsService,
    @Optional() private readonly audit?: AuthAuditService,
  ) {}

  clearCache() {
    this.tokenCache = null;
  }

  async getPublicSettings(): Promise<MicrosoftMailPublicView> {
    const current = await this.settings.get("microsoft_mail");
    return buildMicrosoftMailPublicView(current);
  }

  async getChannelSummary(): Promise<MicrosoftMailChannelSummary> {
    const current = await this.settings.get("microsoft_mail");
    return buildMicrosoftMailChannelSummary(current);
  }

  async updateSettings(
    dto: UpdateMicrosoftMailSettingsDto,
    actorUserId: string,
    meta?: RequestMeta,
  ): Promise<MicrosoftMailPublicView> {
    const current = await this.settings.get("microsoft_mail");
    const cloud: MicrosoftMailCloud = dto.cloud === "china" ? "china" : "global";
    const tenantId = dto.tenantId.trim();
    const clientId = dto.clientId.trim();
    const incomingSecret = dto.clientSecret?.trim() || "";
    const clientSecret = incomingSecret || current.clientSecret;
    const secretExpiresOn =
      dto.secretExpiresOn !== undefined ? dto.secretExpiresOn.trim() : current.secretExpiresOn;
    const redirectUri =
      dto.redirectUri !== undefined ? dto.redirectUri.trim() : current.redirectUri;
    const expectedSenderEmail =
      dto.expectedSenderEmail !== undefined
        ? dto.expectedSenderEmail.trim().toLowerCase()
        : current.expectedSenderEmail;
    const saveToSentItems =
      dto.saveToSentItems !== undefined ? Boolean(dto.saveToSentItems) : current.saveToSentItems;
    const enabled = dto.enabled !== undefined ? Boolean(dto.enabled) : current.enabled;

    if (tenantId && !TENANT_ID_REGEX.test(tenantId)) {
      throw new BadRequestException("Tenant ID 格式无效（请输入租户 GUID 或租户域名）");
    }
    if (clientId && !UUID_REGEX.test(clientId)) {
      throw new BadRequestException("Client ID 格式无效（请输入 Entra 应用的 UUID）");
    }
    if (secretExpiresOn && !isValidCalendarDate(secretExpiresOn)) {
      throw new BadRequestException("Client Secret 到期日格式无效，应为 YYYY-MM-DD");
    }
    if (redirectUri) {
      validateHttpUrl(redirectUri, "回调地址（redirect_uri）");
    }
    if (expectedSenderEmail && !SIMPLE_EMAIL_REGEX.test(expectedSenderEmail)) {
      throw new BadRequestException("指定统一发件邮箱格式无效");
    }

    if (enabled && (!tenantId || !clientId || !clientSecret)) {
      throw new BadRequestException(
        "启用微软统一邮件前，请完整填写 Tenant ID、Client ID 与 Client Secret",
      );
    }

    const wasConnected = Boolean(current.connectedEmail && parseStoredMicrosoftToken(current.tokenJson)?.refresh_token);
    const identityChanged =
      wasConnected &&
      (cloud !== current.cloud ||
        tenantId !== current.tenantId ||
        clientId.toLowerCase() !== current.clientId.toLowerCase());

    if (identityChanged && !incomingSecret) {
      throw new BadRequestException(
        "更换微软云环境、Tenant ID 或 Client ID 时，请同时填写新应用的 Client Secret",
      );
    }

    if (
      wasConnected &&
      !identityChanged &&
      expectedSenderEmail &&
      current.connectedEmail &&
      expectedSenderEmail !== current.connectedEmail.toLowerCase()
    ) {
      throw new BadRequestException(
        `当前已授权发件账号为 ${current.connectedEmail}，与新填写的指定发件邮箱不一致；请先解绑后再修改`,
      );
    }

    const patch: Partial<MicrosoftMailSettings> = {
      enabled,
      cloud,
      tenantId,
      clientId,
      clientSecret,
      secretExpiresOn,
      redirectUri,
      expectedSenderEmail,
      saveToSentItems,
    };

    if (identityChanged) {
      Object.assign(patch, emptyConnectionFields());
    }

    const next = await this.settings.update("microsoft_mail", patch);
    this.clearCache();

    await this.audit?.record({
      eventType: "settings.microsoft_mail.updated",
      actorUserId,
      meta,
      detail: {
        enabled: next.enabled,
        cloud: next.cloud,
        tenantId: next.tenantId,
        clientId: next.clientId,
        secretChanged: Boolean(incomingSecret),
        secretExpiresOn: next.secretExpiresOn || null,
        saveToSentItems: next.saveToSentItems,
        identityReset: identityChanged,
      },
    });

    return buildMicrosoftMailPublicView(next);
  }

  async startConnect(
    actorUserId: string,
    fallbackRedirectUri?: string,
    meta?: RequestMeta,
  ): Promise<{ authorizeUrl: string; browserNonce: string }> {
    const current = await this.settings.get("microsoft_mail");
    this.assertAppReadyForOAuth(current);

    const resolvedRedirectUri = (current.redirectUri || fallbackRedirectUri || "").trim();
    if (!resolvedRedirectUri) {
      throw new BadRequestException("无法推导微软 OAuth 回调地址，请在高级选项中填写回调地址");
    }
    validateHttpUrl(resolvedRedirectUri, "回调地址（redirect_uri）");

    const endpoints = getMicrosoftCloudEndpoints(current.cloud);
    const state = randomToken(32);
    const stateHash = sha256Hex(state);
    const browserNonce = randomToken(24);
    const browserNonceHash = sha256Hex(browserNonce);
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const codeVerifierEnc = sealAuthSecret(codeVerifier);
    const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString();

    await this.db
      .query("DELETE FROM microsoft_mail_oauth_states WHERE expires_at < now()")
      .catch(() => undefined);

    await this.db.query(
      `INSERT INTO microsoft_mail_oauth_states
       (state_hash, actor_user_id, expected_email, code_verifier_enc, redirect_uri, browser_nonce_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        stateHash,
        actorUserId,
        current.expectedSenderEmail,
        codeVerifierEnc,
        resolvedRedirectUri,
        browserNonceHash,
        expiresAt,
      ],
    );

    const query = new URLSearchParams({
      client_id: current.clientId,
      response_type: "code",
      redirect_uri: resolvedRedirectUri,
      response_mode: "query",
      scope: endpoints.scopes,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    if (current.expectedSenderEmail) {
      query.set("login_hint", current.expectedSenderEmail);
    }

    const authorizeUrl = `${endpoints.authBase}/${encodeURIComponent(current.tenantId)}/oauth2/v2.0/authorize?${query.toString()}`;

    await this.audit?.record({
      eventType: "settings.microsoft_mail.connect_started",
      actorUserId,
      meta,
      detail: {
        cloud: current.cloud,
        tenantId: current.tenantId,
        expectedSenderEmail: current.expectedSenderEmail || null,
      },
    });

    return { authorizeUrl, browserNonce };
  }

  async handleCallback(params: {
    code?: string;
    state?: string;
    error?: string;
    errorDescription?: string;
    browserNonce?: string;
    actorUserId: string;
    meta?: RequestMeta;
  }): Promise<{ connectedEmail: string }> {
    if (params.error) {
      const desc = params.errorDescription?.trim();
      const friendly =
        params.error === "access_denied"
          ? "您已取消微软账号授权，或公司租户策略要求管理员先完成权限同意"
          : `微软授权被拒绝（${params.error}${desc ? `: ${desc.slice(0, 160)}` : ""}）`;
      throw new MicrosoftMailFlowError(friendly, "MS_OAUTH_DENIED");
    }

    const state = params.state?.trim() || "";
    const code = params.code?.trim() || "";
    const browserNonce = params.browserNonce?.trim() || "";

    if (!state || !code) {
      throw new MicrosoftMailFlowError("缺少微软授权回调参数（code 或 state），请重新发起授权", "MS_CALLBACK_PARAMS");
    }
    if (!browserNonce) {
      throw new MicrosoftMailFlowError("浏览器授权事务 Cookie 缺失或已过期，请重新点击「授权绑定发件账号」", "MS_NONCE_MISSING");
    }

    const stateHash = sha256Hex(state);
    const stateRes = await this.db.query<OAuthStateRow>(
      `UPDATE microsoft_mail_oauth_states
       SET consumed_at = now()
       WHERE state_hash = $1 AND consumed_at IS NULL AND expires_at > now()
       RETURNING *`,
      [stateHash],
    );
    const record = stateRes.rows[0];
    if (!record) {
      throw new MicrosoftMailFlowError("授权状态无效、已过期或已被使用，请重新发起授权", "MS_STATE_INVALID");
    }
    if (record.actor_user_id !== params.actorUserId) {
      throw new MicrosoftMailFlowError("当前登录管理员与发起授权的账号不一致，请重新发起授权", "MS_ACTOR_MISMATCH");
    }
    if (!safeCompare(record.browser_nonce_hash, sha256Hex(browserNonce))) {
      throw new MicrosoftMailFlowError("浏览器安全校验失败，请在同一浏览器窗口重新发起授权", "MS_NONCE_MISMATCH");
    }

    const current = await this.settings.get("microsoft_mail");
    this.assertAppReadyForOAuth(current);

    const endpoints = getMicrosoftCloudEndpoints(current.cloud);
    const codeVerifier = unsealAuthSecret(record.code_verifier_enc);

    const tokenRes = await fetch(
      `${endpoints.authBase}/${encodeURIComponent(current.tenantId)}/oauth2/v2.0/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: current.clientId,
          client_secret: current.clientSecret,
          grant_type: "authorization_code",
          code,
          code_verifier: codeVerifier,
          redirect_uri: record.redirect_uri,
          scope: endpoints.scopes,
        }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      },
    );

    const tokenData = (await safeJson(tokenRes)) as MicrosoftTokenResponse | null;
    if (!tokenRes.ok || !tokenData?.access_token) {
      const detail = formatOAuthError(tokenData, tokenRes.status);
      throw new MicrosoftMailFlowError(
        `微软令牌交换失败，请核对 Client Secret 与回调地址配置（${detail}）`,
        "MS_TOKEN_EXCHANGE_FAILED",
      );
    }
    if (!tokenData.refresh_token) {
      throw new MicrosoftMailFlowError(
        "微软未返回 refresh_token，请确认 Entra 应用已允许 offline_access 权限后重新授权",
        "MS_NO_REFRESH_TOKEN",
      );
    }

    const meRes = await fetch(`${endpoints.graphBase}/v1.0/me?$select=mail,userPrincipalName,displayName`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const meData = (await safeJson(meRes)) as MicrosoftMeResponse | null;
    if (!meRes.ok || !meData) {
      throw new MicrosoftMailFlowError(
        `获取微软账号信息（/v1.0/me）失败（HTTP ${meRes.status}），请确认已授予 User.Read 权限`,
        "MS_ME_FAILED",
      );
    }

    const connectedEmail = (meData.mail || meData.userPrincipalName || "").trim().toLowerCase();
    const connectedDisplayName = (meData.displayName || "").trim();
    if (!connectedEmail || !SIMPLE_EMAIL_REGEX.test(connectedEmail)) {
      throw new MicrosoftMailFlowError("无法从微软账号读取有效的发件邮箱地址", "MS_EMAIL_MISSING");
    }

    const expectedEmail = (record.expected_email || current.expectedSenderEmail || "").trim().toLowerCase();
    if (expectedEmail && connectedEmail !== expectedEmail) {
      throw new MicrosoftMailFlowError(
        `实际授权的微软账号（${connectedEmail}）与指定的统一发件邮箱（${expectedEmail}）不一致，请使用指定发件账号重新授权`,
        "MS_EMAIL_MISMATCH",
      );
    }

    const obtainedAt = Date.now();
    const expiresInSec = parseExpiresIn(tokenData.expires_in);
    const tokenExpiresAt = new Date(obtainedAt + expiresInSec * 1000).toISOString();
    const nowIso = new Date(obtainedAt).toISOString();
    const storedToken: StoredMicrosoftMailToken = {
      access_token: tokenData.access_token,
      refresh_token: tokenData.refresh_token,
      expires_in: expiresInSec,
      token_type: tokenData.token_type || "Bearer",
      scope: tokenData.scope || endpoints.scopes,
      obtained_at: obtainedAt,
    };

    await this.settings.update("microsoft_mail", {
      enabled: true,
      connectedEmail,
      connectedDisplayName,
      connectedAt: nowIso,
      connectedByUserId: params.actorUserId,
      tokenJson: JSON.stringify(storedToken),
      tokenExpiresAt,
      lastRefreshedAt: nowIso,
      lastError: "",
      lastErrorAt: "",
    });

    this.tokenCache = {
      accessToken: tokenData.access_token,
      expiresAtMs: obtainedAt + expiresInSec * 1000,
      connectedEmail,
      tokenExpiresAt,
      cloud: current.cloud,
    };

    await this.audit?.record({
      eventType: "settings.microsoft_mail.connected",
      actorUserId: params.actorUserId,
      meta: params.meta,
      detail: {
        cloud: current.cloud,
        connectedEmail,
        connectedDisplayName: connectedDisplayName || null,
      },
    });

    return { connectedEmail };
  }

  async disconnect(actorUserId: string, meta?: RequestMeta): Promise<MicrosoftMailPublicView> {
    const current = await this.settings.get("microsoft_mail");
    const previousEmail = current.connectedEmail;
    const next = await this.settings.update("microsoft_mail", emptyConnectionFields());
    this.clearCache();

    await this.audit?.record({
      eventType: "settings.microsoft_mail.disconnected",
      actorUserId,
      meta,
      detail: { previousEmail: previousEmail || null },
    });

    return buildMicrosoftMailPublicView(next);
  }

  async sendMail(input: SendMicrosoftMailInput): Promise<{ sender: string; recipients: string[] }> {
    const recipients = Array.from(
      new Set(
        input.to
          .map((item) => item.trim())
          .filter((item) => SIMPLE_EMAIL_REGEX.test(item)),
      ),
    );
    if (!recipients.length) {
      throw new Error("未指定有效的邮件收件人地址");
    }

    const replyTo = (input.replyTo ?? [])
      .map((item) => item.trim())
      .filter((item) => SIMPLE_EMAIL_REGEX.test(item));

    const sendWithToken = async (forceRefresh: boolean) => {
      const auth = await this.getValidAccessToken(forceRefresh);
      const payload: Record<string, unknown> = {
        message: {
          subject: input.subject,
          body: {
            contentType: "HTML",
            content: input.html,
          },
          toRecipients: recipients.map((address) => ({ emailAddress: { address } })),
          ...(replyTo.length
            ? { replyTo: replyTo.map((address) => ({ emailAddress: { address } })) }
            : {}),
        },
        saveToSentItems: auth.saveToSentItems,
      };

      const maxAttempts = 3;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const response = await fetch(`${auth.graphBase}/v1.0/me/sendMail`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${auth.accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });

        if (response.ok) {
          return { sender: auth.senderEmail, recipients };
        }

        if (response.status === 401 && !forceRefresh) {
          return null; // signal caller to force-refresh once
        }

        if ((response.status === 429 || response.status === 503) && attempt < maxAttempts) {
          const retryAfterSec = parseRetryAfterSeconds(response.headers.get("retry-after"), attempt * 2);
          this.logger.warn(
            `Microsoft Graph sendMail throttled (HTTP ${response.status}), retrying in ${retryAfterSec}s (attempt ${attempt}/${maxAttempts})`,
          );
          await sleep(retryAfterSec * 1000);
          continue;
        }

        const errText = await extractGraphError(response);
        if (response.status === 401 || response.status === 403) {
          await this.recordRuntimeError(
            `Graph 发信被拒绝（HTTP ${response.status}）：${errText}`,
          );
        }
        throw new Error(`微软邮件发送失败（HTTP ${response.status}）：${errText}`);
      }

      throw new Error("微软邮件发送失败：重试次数已耗尽");
    };

    const firstAttempt = await sendWithToken(false);
    if (firstAttempt) return firstAttempt;

    const retryAttempt = await sendWithToken(true);
    if (retryAttempt) return retryAttempt;
    throw new Error("微软发件账号令牌已失效，请平台管理员前往「系统配置 → 微软统一邮件」重新授权");
  }

  async sendTestEmail(
    recipientInput: string | undefined,
    actor: PublicUser,
  ): Promise<{ ok: true; sender: string; recipient: string; message: string }> {
    const current = await this.settings.get("microsoft_mail");
    const target = (recipientInput?.trim() || actor.email?.trim() || current.connectedEmail || "").trim();
    if (!target || !SIMPLE_EMAIL_REGEX.test(target)) {
      throw new BadRequestException("请填写有效的测试收件人邮箱地址");
    }

    const nowText = new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    const html = `
      <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#1f2937;line-height:1.7;">
        <h2 style="margin:0 0 12px;color:#0d5d4f;">市场情报助手 · 微软统一邮件测试</h2>
        <p style="margin:0 0 12px;">这是一封来自平台级 <strong>Microsoft Graph 统一邮件通道</strong> 的连通性测试邮件。</p>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 16px;font-size:13px;">
          <div><strong>统一发件账号：</strong>${escapeHtml(current.connectedEmail || "未识别")}</div>
          <div><strong>触发管理员：</strong>${escapeHtml(actor.displayName || actor.username)}</div>
          <div><strong>发送时间（北京时间）：</strong>${escapeHtml(nowText)}</div>
        </div>
        <p style="margin:16px 0 0;font-size:12px;color:#64748b;">如果您收到此邮件，说明全平台各工作空间的定时研报与手动邮件投递通道已就绪。</p>
      </div>
    `;

    const result = await this.sendMail({
      to: [target],
      subject: "【测试】市场情报助手 · 微软统一邮件通道连通验证",
      html,
    });

    return {
      ok: true,
      sender: result.sender,
      recipient: target,
      message: `测试邮件已通过 ${result.sender} 发送至 ${target}`,
    };
  }

  private async getValidAccessToken(forceRefresh: boolean): Promise<{
    accessToken: string;
    senderEmail: string;
    graphBase: string;
    saveToSentItems: boolean;
  }> {
    const current = await this.settings.get("microsoft_mail");
    this.assertReadyForSending(current);

    const endpoints = getMicrosoftCloudEndpoints(current.cloud);
    const nowMs = Date.now();

    if (!forceRefresh) {
      if (
        this.tokenCache &&
        this.tokenCache.connectedEmail === current.connectedEmail &&
        this.tokenCache.cloud === current.cloud &&
        this.tokenCache.tokenExpiresAt === current.tokenExpiresAt &&
        this.tokenCache.expiresAtMs - nowMs > ACCESS_TOKEN_REFRESH_BUFFER_MS
      ) {
        return {
          accessToken: this.tokenCache.accessToken,
          senderEmail: current.connectedEmail,
          graphBase: endpoints.graphBase,
          saveToSentItems: current.saveToSentItems,
        };
      }

      const stored = parseStoredMicrosoftToken(current.tokenJson);
      const storedExpiresMs = current.tokenExpiresAt ? Date.parse(current.tokenExpiresAt) : NaN;
      if (
        stored?.access_token &&
        Number.isFinite(storedExpiresMs) &&
        storedExpiresMs - nowMs > ACCESS_TOKEN_REFRESH_BUFFER_MS
      ) {
        this.tokenCache = {
          accessToken: stored.access_token,
          expiresAtMs: storedExpiresMs,
          connectedEmail: current.connectedEmail,
          tokenExpiresAt: current.tokenExpiresAt,
          cloud: current.cloud,
        };
        return {
          accessToken: stored.access_token,
          senderEmail: current.connectedEmail,
          graphBase: endpoints.graphBase,
          saveToSentItems: current.saveToSentItems,
        };
      }
    }

    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    const refreshTask = this.refreshAccessTokenLocked(forceRefresh).finally(() => {
      this.refreshInFlight = null;
    });
    this.refreshInFlight = refreshTask;
    return refreshTask;
  }

  private async refreshAccessTokenLocked(forceRefresh: boolean): Promise<{
    accessToken: string;
    senderEmail: string;
    graphBase: string;
    saveToSentItems: boolean;
  }> {
    const execute = async () => {
      const latest = await this.settings.get("microsoft_mail");
      this.assertReadyForSending(latest);
      const endpoints = getMicrosoftCloudEndpoints(latest.cloud);
      const stored = parseStoredMicrosoftToken(latest.tokenJson);
      if (!stored?.refresh_token) {
        throw new Error("微软发件账号尚未授权，请平台管理员前往「系统配置 → 微软统一邮件」完成授权绑定");
      }

      // Double-check after acquiring cross-process lock in case another worker already refreshed.
      if (!forceRefresh && stored.access_token && latest.tokenExpiresAt) {
        const expiresMs = Date.parse(latest.tokenExpiresAt);
        if (Number.isFinite(expiresMs) && expiresMs - Date.now() > ACCESS_TOKEN_REFRESH_BUFFER_MS) {
          this.tokenCache = {
            accessToken: stored.access_token,
            expiresAtMs: expiresMs,
            connectedEmail: latest.connectedEmail,
            tokenExpiresAt: latest.tokenExpiresAt,
            cloud: latest.cloud,
          };
          return {
            accessToken: stored.access_token,
            senderEmail: latest.connectedEmail,
            graphBase: endpoints.graphBase,
            saveToSentItems: latest.saveToSentItems,
          };
        }
      }

      const response = await fetch(
        `${endpoints.authBase}/${encodeURIComponent(latest.tenantId)}/oauth2/v2.0/token`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: latest.clientId,
            client_secret: latest.clientSecret,
            grant_type: "refresh_token",
            refresh_token: stored.refresh_token,
            scope: endpoints.scopes,
          }),
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        },
      );

      const refreshed = (await safeJson(response)) as MicrosoftTokenResponse | null;
      if (!response.ok || !refreshed?.access_token) {
        this.clearCache();
        const detail = formatOAuthError(refreshed, response.status);
        const isGrantInvalid =
          refreshed?.error === "invalid_grant" ||
          detail.includes("AADSTS70008") ||
          detail.includes("AADSTS50173");
        const message = isGrantInvalid
          ? `微软发件账号授权已失效，请平台管理员前往「系统配置 → 微软统一邮件」重新授权（${detail}）`
          : `刷新微软发件令牌失败（${detail}）`;
        await this.recordRuntimeError(message);
        throw new Error(message);
      }

      const obtainedAt = Date.now();
      const expiresInSec = parseExpiresIn(refreshed.expires_in);
      const tokenExpiresAt = new Date(obtainedAt + expiresInSec * 1000).toISOString();
      const nowIso = new Date(obtainedAt).toISOString();
      const nextToken: StoredMicrosoftMailToken = {
        access_token: refreshed.access_token,
        refresh_token: refreshed.refresh_token || stored.refresh_token,
        expires_in: expiresInSec,
        token_type: refreshed.token_type || stored.token_type || "Bearer",
        scope: refreshed.scope || stored.scope || endpoints.scopes,
        obtained_at: obtainedAt,
      };

      await this.settings.update("microsoft_mail", {
        tokenJson: JSON.stringify(nextToken),
        tokenExpiresAt,
        lastRefreshedAt: nowIso,
        lastError: "",
        lastErrorAt: "",
      });

      this.tokenCache = {
        accessToken: refreshed.access_token,
        expiresAtMs: obtainedAt + expiresInSec * 1000,
        connectedEmail: latest.connectedEmail,
        tokenExpiresAt,
        cloud: latest.cloud,
      };

      return {
        accessToken: refreshed.access_token,
        senderEmail: latest.connectedEmail,
        graphBase: endpoints.graphBase,
        saveToSentItems: latest.saveToSentItems,
      };
    };

    if (typeof this.db.withAdvisoryLock === "function") {
      return this.db.withAdvisoryLock(ADVISORY_LOCK_KEY, execute);
    }
    return execute();
  }

  private assertAppReadyForOAuth(config: MicrosoftMailSettings) {
    if (!isMicrosoftMailConfigured(config)) {
      throw new BadRequestException(
        "微软统一邮件应用参数不完整，请先填写 Tenant ID、Client ID 与 Client Secret",
      );
    }
    if (isMicrosoftSecretExpired(config.secretExpiresOn)) {
      throw new BadRequestException(
        `微软应用 Client Secret 已到截止日期（${config.secretExpiresOn}），请先更新密钥与截止日期`,
      );
    }
  }

  private assertReadyForSending(config: MicrosoftMailSettings) {
    if (!config.enabled) {
      throw new Error("平台尚未启用微软统一邮件通道，请联系平台管理员在「系统配置 → 微软统一邮件」中启用");
    }
    if (!isMicrosoftMailConfigured(config)) {
      throw new Error("平台微软统一邮件应用参数不完整，请联系平台管理员补全配置");
    }
    if (isMicrosoftSecretExpired(config.secretExpiresOn)) {
      throw new Error(
        `平台微软邮件应用密钥已到期（${config.secretExpiresOn}），请联系平台管理员更新 Client Secret`,
      );
    }
    const stored = parseStoredMicrosoftToken(config.tokenJson);
    if (!config.connectedEmail || !stored?.refresh_token) {
      throw new Error("平台微软发件账号尚未完成 OAuth 授权绑定，请联系平台管理员先完成授权");
    }
  }

  private async recordRuntimeError(message: string) {
    await this.settings
      .update("microsoft_mail", {
        lastError: message.slice(0, 500),
        lastErrorAt: new Date().toISOString(),
      })
      .catch(() => undefined);
  }
}

function emptyConnectionFields(): Partial<MicrosoftMailSettings> {
  return {
    connectedEmail: "",
    connectedDisplayName: "",
    connectedAt: "",
    connectedByUserId: "",
    tokenJson: "",
    tokenExpiresAt: "",
    lastRefreshedAt: "",
    lastError: "",
    lastErrorAt: "",
  };
}

function validateHttpUrl(value: string, label: string) {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new BadRequestException(`${label}格式无效，请输入完整的 HTTP/HTTPS URL`);
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new BadRequestException(`${label}仅支持 HTTP/HTTPS 协议`);
  }
}

function isValidCalendarDate(value: string): boolean {
  if (!DATE_REGEX.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function parseExpiresIn(value: number | string | undefined): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 3600;
  return Math.max(60, Math.floor(num));
}

function parseRetryAfterSeconds(header: string | null, fallbackSec: number): number {
  if (!header) return Math.min(15, Math.max(1, fallbackSec));
  const numeric = Number(header.trim());
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.min(15, Math.max(1, Math.ceil(numeric)));
  }
  const parsedDate = Date.parse(header);
  if (Number.isFinite(parsedDate)) {
    const diffSec = Math.ceil((parsedDate - Date.now()) / 1000);
    if (diffSec > 0) return Math.min(15, Math.max(1, diffSec));
  }
  return Math.min(15, Math.max(1, fallbackSec));
}

async function safeJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function formatOAuthError(payload: MicrosoftTokenResponse | null, status: number): string {
  if (!payload) return `HTTP ${status}`;
  const code = payload.error?.trim();
  const desc = payload.error_description?.split("\n")[0]?.trim();
  if (code && desc) return `${code}: ${desc.slice(0, 180)}`;
  if (desc) return desc.slice(0, 180);
  if (code) return code;
  return `HTTP ${status}`;
}

async function extractGraphError(res: Response): Promise<string> {
  const payload = (await safeJson(res)) as {
    error?: { code?: string; message?: string };
  } | null;
  const code = payload?.error?.code?.trim();
  const message = payload?.error?.message?.trim();
  if (code && message) return `${code}: ${message.slice(0, 200)}`;
  if (message) return message.slice(0, 200);
  if (code) return code;
  return `HTTP ${res.status}`;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (ch) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[ch] ?? ch,
  );
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
