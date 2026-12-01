import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";
import {
  DeliverySettings,
  LlmSettings,
  Mp2RssSettings,
  OidcSettings,
  OidcTokenAuthMethod,
} from "./settings.types";

export const DEFAULT_MP2RSS_BASE_URL = "https://mp2rss.bugcode.dev";
export const DEFAULT_MP2RSS_POLL_INTERVAL_SEC = 1800;
export const MIN_MP2RSS_POLL_INTERVAL_SEC = 300;
export const MAX_MP2RSS_POLL_INTERVAL_SEC = 86400;
export const DEFAULT_OIDC_SCOPES = "openid profile email employee";
export const DEFAULT_OIDC_BUTTON_LABEL = "使用 wec-work 统一认证登录";

interface SettingsMap {
  llm: LlmSettings;
  mp2rss: Mp2RssSettings;
  delivery: DeliverySettings;
  oidc: OidcSettings;
}

type SettingKey = keyof SettingsMap;

function parseEnvBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function parseEmployeeNoList(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const list: string[] = [];
  for (const part of raw.split(/[\s,;，；]+/)) {
    const cleaned = part.trim().toUpperCase();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      list.push(cleaned);
    }
  }
  return list;
}

function clampSessionTtl(value: unknown, fallback = 8): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(24, Math.max(1, Math.round(num)));
}

export function clampMp2RssPollIntervalSec(
  value: unknown,
  fallback = DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(MAX_MP2RSS_POLL_INTERVAL_SEC, Math.max(MIN_MP2RSS_POLL_INTERVAL_SEC, Math.round(num)));
}

function defaultSetting<K extends SettingKey>(key: K): SettingsMap[K] {
  if (key === "llm") {
    return {
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      model: "gpt-5-mini",
      temperature: 0.2,
      maxDocuments: 40,
    } satisfies LlmSettings as SettingsMap[K];
  }
  if (key === "mp2rss") {
    return {
      baseUrl: process.env.MP2RSS_BASE_URL?.trim() || DEFAULT_MP2RSS_BASE_URL,
      feedKey: process.env.MP2RSS_FEED_KEY?.trim() || "",
      pollIntervalSec: clampMp2RssPollIntervalSec(
        process.env.MP2RSS_POLL_INTERVAL_SEC,
        DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
      ),
    } satisfies Mp2RssSettings as SettingsMap[K];
  }
  if (key === "oidc") {
    const isPublic = parseEnvBool(process.env.OIDC_IS_PUBLIC, false);
    const rawMethod = process.env.OIDC_TOKEN_AUTH_METHOD?.trim();
    const tokenEndpointAuthMethod: OidcTokenAuthMethod = isPublic
      ? "none"
      : rawMethod === "client_secret_post"
        ? "client_secret_post"
        : "client_secret_basic";
    return {
      enabled: parseEnvBool(process.env.OIDC_ENABLED, false),
      issuer: process.env.OIDC_ISSUER?.trim() || "",
      clientId: process.env.OIDC_CLIENT_ID?.trim() || "",
      clientSecret: process.env.OIDC_CLIENT_SECRET?.trim() || "",
      isPublic,
      tokenEndpointAuthMethod,
      redirectUri: process.env.OIDC_REDIRECT_URI?.trim() || "",
      postLogoutRedirectUri: process.env.OIDC_POST_LOGOUT_REDIRECT_URI?.trim() || "",
      scopes: process.env.OIDC_SCOPES?.trim() || DEFAULT_OIDC_SCOPES,
      allowJit: parseEnvBool(process.env.OIDC_ALLOW_JIT, true),
      requireEmployeeNo: parseEnvBool(process.env.OIDC_REQUIRE_EMPLOYEE_NO, true),
      adminEmployeeNos: parseEmployeeNoList(process.env.OIDC_ADMIN_EMPLOYEE_NOS),
      localLoginEnabled: parseEnvBool(process.env.AUTH_LOCAL_LOGIN_ENABLED, true),
      sessionTtlHours: clampSessionTtl(process.env.SESSION_TTL_HOURS, 8),
      buttonLabel: process.env.OIDC_BUTTON_LABEL?.trim() || DEFAULT_OIDC_BUTTON_LABEL,
      autoRedirect: parseEnvBool(process.env.OIDC_AUTO_REDIRECT, false),
    } satisfies OidcSettings as SettingsMap[K];
  }
  return {
    smtpHost: "",
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: "",
    smtpPassword: "",
    mailFrom: "",
    webhookUrl: "",
    webhookBearerToken: "",
  } satisfies DeliverySettings as SettingsMap[K];
}

@Injectable()
export class SettingsService {
  private readonly encryptionKey = createHash("sha256")
    .update(process.env.SETTINGS_ENCRYPTION_KEY ?? "development-only-key")
    .digest();

  constructor(private readonly db: PostgresService) {}

  async get<K extends SettingKey>(key: K): Promise<SettingsMap[K]> {
    const base = defaultSetting(key);
    const result = await this.db.query<{ value: { sealed?: string } }>(
      "SELECT value FROM app_settings WHERE key = $1",
      [key],
    );
    if (!result.rowCount) return base;
    try {
      const parsed = JSON.parse(this.decrypt(result.rows[0].value.sealed ?? "")) as Partial<SettingsMap[K]>;
      const merged = { ...base, ...parsed };
      if (key === "mp2rss") {
        const mp2rss = merged as Mp2RssSettings;
        const envDefaults = base as Mp2RssSettings;
        return {
          baseUrl: mp2rss.baseUrl?.trim() || envDefaults.baseUrl,
          feedKey: mp2rss.feedKey?.trim() || envDefaults.feedKey,
          pollIntervalSec: clampMp2RssPollIntervalSec(
            mp2rss.pollIntervalSec,
            envDefaults.pollIntervalSec,
          ),
        } as SettingsMap[K];
      }
      if (key === "oidc") {
        const oidc = merged as OidcSettings;
        const envDefaults = base as OidcSettings;
        const isPublic = Boolean(oidc.isPublic);
        const tokenEndpointAuthMethod: OidcTokenAuthMethod = isPublic
          ? "none"
          : oidc.tokenEndpointAuthMethod === "client_secret_post"
            ? "client_secret_post"
            : "client_secret_basic";
        return {
          ...oidc,
          issuer: oidc.issuer?.trim() || "",
          clientId: oidc.clientId?.trim() || "",
          clientSecret: oidc.clientSecret?.trim() || envDefaults.clientSecret,
          isPublic,
          tokenEndpointAuthMethod,
          redirectUri: oidc.redirectUri?.trim() || "",
          postLogoutRedirectUri: oidc.postLogoutRedirectUri?.trim() || "",
          scopes: oidc.scopes?.trim() || DEFAULT_OIDC_SCOPES,
          adminEmployeeNos: Array.isArray(oidc.adminEmployeeNos)
            ? Array.from(
                new Set(
                  oidc.adminEmployeeNos
                    .map((item) => String(item).trim().toUpperCase())
                    .filter(Boolean),
                ),
              )
            : envDefaults.adminEmployeeNos,
          sessionTtlHours: clampSessionTtl(oidc.sessionTtlHours, envDefaults.sessionTtlHours),
          buttonLabel: oidc.buttonLabel?.trim() || DEFAULT_OIDC_BUTTON_LABEL,
        } as SettingsMap[K];
      }
      return merged;
    } catch {
      return base;
    }
  }

  async update<K extends SettingKey>(key: K, patch: Partial<SettingsMap[K]>) {
    const current = await this.get(key);
    const next = { ...current, ...patch };
    const sealed = this.encrypt(JSON.stringify(next));
    await this.db.query(
      `INSERT INTO app_settings(key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify({ sealed })],
    );
    return next;
  }

  publicView<K extends SettingKey>(key: K, value: SettingsMap[K]) {
    const copy = { ...value } as Record<string, unknown>;
    const secretFields: Record<SettingKey, string[]> = {
      llm: ["apiKey"],
      mp2rss: ["feedKey"],
      delivery: ["smtpPassword", "webhookBearerToken"],
      oidc: ["clientSecret"],
    };
    for (const field of secretFields[key]) {
      const hasValue = Boolean(copy[field]);
      copy[`has${field[0].toUpperCase()}${field.slice(1)}`] = hasValue;
      copy[field] = "";
    }
    return copy;
  }

  async getTenantDelivery(tenantId: string): Promise<DeliverySettings> {
    const base = defaultSetting("delivery");
    const result = await this.db.query<{ value: { sealed?: string } }>(
      "SELECT value FROM tenant_settings WHERE tenant_id = $1 AND key = 'delivery'",
      [tenantId],
    );
    if (!result.rowCount) return base;
    try {
      const parsed = JSON.parse(this.decrypt(result.rows[0].value.sealed ?? "")) as Partial<DeliverySettings>;
      return { ...base, ...parsed };
    } catch {
      return base;
    }
  }

  async updateTenantDelivery(
    tenantId: string,
    patch: Partial<DeliverySettings>,
    updatedByUserId?: string | null,
  ): Promise<DeliverySettings> {
    const current = await this.getTenantDelivery(tenantId);
    const next: DeliverySettings = {
      ...current,
      ...patch,
      smtpPassword: patch.smtpPassword || current.smtpPassword,
      webhookUrl: patch.webhookUrl ?? current.webhookUrl,
      webhookBearerToken: patch.webhookBearerToken || current.webhookBearerToken,
    };
    const sealed = this.encrypt(JSON.stringify(next));
    await this.db.query(
      `INSERT INTO tenant_settings(tenant_id, key, value, updated_by_user_id, updated_at)
       VALUES ($1, 'delivery', $2::jsonb, $3, now())
       ON CONFLICT(tenant_id, key)
       DO UPDATE SET value = EXCLUDED.value, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`,
      [tenantId, JSON.stringify({ sealed }), updatedByUserId ?? null],
    );
    return next;
  }

  async updateMp2RssPollInterval(pollIntervalSec: number): Promise<Mp2RssSettings> {
    const normalized = clampMp2RssPollIntervalSec(pollIntervalSec);
    const next = await this.update("mp2rss", { pollIntervalSec: normalized });
    await this.applyMp2RssPollIntervalToSources(normalized);
    return next;
  }

  async applyMp2RssPollIntervalToSources(pollIntervalSec: number): Promise<void> {
    const normalized = clampMp2RssPollIntervalSec(pollIntervalSec);
    await this.db.query(
      `UPDATE sources s
       SET poll_interval_sec = $1,
           next_poll_at = CASE
             WHEN s.enabled
               AND EXISTS (
                 SELECT 1 FROM source_provider_bindings b2
                 WHERE b2.source_id = s.id AND b2.provider = 'mp2rss' AND b2.enabled AND b2.status = 'active'
               )
               AND s.next_poll_at > now() + ($1 * interval '1 second')
             THEN now() + ($1 * interval '1 second')
             ELSE s.next_poll_at
           END,
           updated_at = now()
       WHERE EXISTS (
         SELECT 1 FROM source_provider_bindings b
         WHERE b.source_id = s.id AND b.provider = 'mp2rss'
       )`,
      [normalized],
    );
  }

  async getReadiness(tenantId?: string) {
    const [mp2rss, llm, delivery, oidc] = await Promise.all([
      this.get("mp2rss"),
      this.get("llm"),
      tenantId ? this.getTenantDelivery(tenantId) : this.get("delivery"),
      this.get("oidc"),
    ]);
    return {
      mp2rssConfigured: Boolean(mp2rss.feedKey),
      mp2rssPollIntervalSec: mp2rss.pollIntervalSec,
      llmConfigured: Boolean(llm.apiKey),
      llmModel: llm.model || "",
      deliveryConfigured: Boolean(delivery.smtpHost || delivery.webhookUrl),
      oidcEnabled: Boolean(oidc.enabled && oidc.issuer && oidc.clientId && oidc.redirectUri),
    };
  }

  private encrypt(plainText: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.encryptionKey, iv);
    const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, encrypted]).toString("base64url");
  }

  private decrypt(value: string) {
    const packed = Buffer.from(value, "base64url");
    const iv = packed.subarray(0, 12);
    const tag = packed.subarray(12, 28);
    const encrypted = packed.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", this.encryptionKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  }
}
