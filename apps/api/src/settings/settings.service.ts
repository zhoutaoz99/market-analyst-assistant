import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";
import { DeliverySettings, LlmSettings, Mp2RssSettings } from "./settings.types";

export const DEFAULT_MP2RSS_BASE_URL = "https://mp2rss.bugcode.dev";

interface SettingsMap {
  llm: LlmSettings;
  mp2rss: Mp2RssSettings;
  delivery: DeliverySettings;
}

type SettingKey = keyof SettingsMap;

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
    } satisfies Mp2RssSettings as SettingsMap[K];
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
    };
    for (const field of secretFields[key]) {
      const hasValue = Boolean(copy[field]);
      copy[`has${field[0].toUpperCase()}${field.slice(1)}`] = hasValue;
      copy[field] = "";
    }
    return copy;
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
