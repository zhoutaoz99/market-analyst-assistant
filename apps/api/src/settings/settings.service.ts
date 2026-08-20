import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";
import { DeliverySettings, LlmSettings, WeRssSettings } from "./settings.types";

const defaults: {
  werss: WeRssSettings;
  llm: LlmSettings;
  delivery: DeliverySettings;
} = {
  werss: {
    baseUrl: process.env.WERSS_BASE_URL ?? "http://localhost:8001",
    apiBasePath: "/api/v1/wx",
    accessKey: "",
    secretKey: "",
    requestTimeoutMs: 30000,
  } satisfies WeRssSettings,
  llm: {
    baseUrl: "https://api.openai.com/v1",
    apiKey: "",
    model: "gpt-5-mini",
    temperature: 0.2,
    maxDocuments: 40,
  } satisfies LlmSettings,
  delivery: {
    smtpHost: "",
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: "",
    smtpPassword: "",
    mailFrom: "",
    webhookUrl: "",
    webhookBearerToken: "",
  } satisfies DeliverySettings,
};

type SettingKey = keyof typeof defaults;

@Injectable()
export class SettingsService {
  private readonly encryptionKey = createHash("sha256")
    .update(process.env.SETTINGS_ENCRYPTION_KEY ?? "development-only-key")
    .digest();

  constructor(private readonly db: PostgresService) {}

  async get<K extends SettingKey>(key: K): Promise<(typeof defaults)[K]> {
    const result = await this.db.query<{ value: { sealed?: string } }>(
      "SELECT value FROM app_settings WHERE key = $1",
      [key],
    );
    if (!result.rowCount) return this.applyRuntimeOverrides(key, { ...defaults[key] });
    try {
      const parsed = JSON.parse(this.decrypt(result.rows[0].value.sealed ?? ""));
      return this.applyRuntimeOverrides(key, { ...defaults[key], ...parsed });
    } catch {
      return this.applyRuntimeOverrides(key, { ...defaults[key] });
    }
  }

  async update<K extends SettingKey>(key: K, patch: Partial<(typeof defaults)[K]>) {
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

  publicView<K extends SettingKey>(key: K, value: (typeof defaults)[K]) {
    const copy = { ...value } as Record<string, unknown>;
    const secretFields: Record<SettingKey, string[]> = {
      werss: ["accessKey", "secretKey"],
      llm: ["apiKey"],
      delivery: ["smtpPassword", "webhookBearerToken"],
    };
    for (const field of secretFields[key]) {
      const hasValue = Boolean(copy[field]);
      copy[`has${field[0].toUpperCase()}${field.slice(1)}`] = hasValue;
      copy[field] = "";
    }
    return copy;
  }

  private applyRuntimeOverrides<K extends SettingKey>(key: K, value: (typeof defaults)[K]): (typeof defaults)[K] {
    if (key === "werss" && process.env.WERSS_BASE_URL) {
      return { ...value, baseUrl: process.env.WERSS_BASE_URL } as (typeof defaults)[K];
    }
    return value;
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
