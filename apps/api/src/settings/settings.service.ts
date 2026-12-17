import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import {
  BUILTIN_REPORT_PROMPT_TEMPLATES,
  DEFAULT_BUILTIN_TEMPLATE_ID,
  MAX_CUSTOM_PROMPT_TEMPLATES,
  MAX_REPORT_PROMPT_PROFILES,
  normalizeTemplateFields,
  renderReportPromptTemplate,
  ReportPromptEntryConfig,
  ReportPromptMode,
  ReportPromptProfile,
  ReportPromptTemplate,
  ReportPromptTemplateField,
  sanitizeTemplateValues,
} from "../reports/report-prompt-templates";
import {
  buildDefaultReportSystemPrompt,
  DEFAULT_REPORT_SYSTEM_PROMPTS,
  normalizeCustomSystemPrompt,
  REPORT_SYSTEM_PROMPT_MAX_LENGTH,
  REPORT_TYPE_LABELS,
  REPORT_TYPES,
  ReportPeriodScope,
  ReportType,
} from "../reports/reports.types";
import {
  DeliverySettings,
  LlmSettings,
  MicrosoftMailCloud,
  MicrosoftMailSettings,
  Mp2RssSettings,
  OidcSettings,
  OidcTokenAuthMethod,
  ReportPromptSettings,
  ReportPromptSettingsView,
} from "./settings.types";
import {
  buildMicrosoftMailPublicView,
  isMicrosoftMailReady,
} from "./microsoft-mail.utils";

interface StoredReportPromptSettings {
  daily?: string;
  weekly?: string;
  monthly?: string;
  quarterly?: string;
  yearly?: string;
  configs?: Partial<Record<ReportType, Partial<ReportPromptEntryConfig>>>;
  profiles?: ReportPromptProfile[];
  customTemplates?: ReportPromptTemplate[];
}

export interface UpdateTenantReportPromptsPatch {
  daily?: string;
  weekly?: string;
  monthly?: string;
  quarterly?: string;
  yearly?: string;
  configs?: Partial<Record<ReportType, Partial<ReportPromptEntryConfig>>>;
}

export interface UpsertReportPromptProfileInput {
  name: string;
  description?: string;
  reportType: ReportType;
  groupIds?: string[];
  mode?: ReportPromptMode;
  fulltext?: string;
  templateId?: string | null;
  templateValues?: Record<string, string>;
  deliveryChannels?: string[];
  deliveryRecipients?: string[];
  periodScope?: ReportPeriodScope;
}

export interface UpsertReportPromptTemplateInput {
  name: string;
  description?: string;
  kind?: ReportPromptMode;
  content: string;
  fields?: Array<Partial<ReportPromptTemplateField>>;
}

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
  microsoft_mail: MicrosoftMailSettings;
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
  if (key === "microsoft_mail") {
    return {
      enabled: false,
      cloud: "global",
      tenantId: "",
      clientId: "",
      clientSecret: "",
      secretExpiresOn: "",
      redirectUri: "",
      expectedSenderEmail: "",
      saveToSentItems: false,
      connectedEmail: "",
      connectedDisplayName: "",
      connectedAt: "",
      connectedByUserId: "",
      tokenJson: "",
      tokenExpiresAt: "",
      lastRefreshedAt: "",
      lastError: "",
      lastErrorAt: "",
    } satisfies MicrosoftMailSettings as SettingsMap[K];
  }
  return {
    webhookUrl: "",
    webhookBearerToken: "",
    wecomBotId: "",
    wecomBotSecret: "",
    wecomDefaultChatId: "",
    wecomSendMode: "file",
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
      if (key === "microsoft_mail") {
        const ms = merged as MicrosoftMailSettings;
        const cloud: MicrosoftMailCloud = ms.cloud === "china" ? "china" : "global";
        return {
          ...ms,
          enabled: Boolean(ms.enabled),
          cloud,
          tenantId: ms.tenantId?.trim() || "",
          clientId: ms.clientId?.trim() || "",
          clientSecret: ms.clientSecret?.trim() || "",
          secretExpiresOn: ms.secretExpiresOn?.trim() || "",
          redirectUri: ms.redirectUri?.trim() || "",
          expectedSenderEmail: ms.expectedSenderEmail?.trim().toLowerCase() || "",
          saveToSentItems: Boolean(ms.saveToSentItems),
          connectedEmail: ms.connectedEmail?.trim().toLowerCase() || "",
          connectedDisplayName: ms.connectedDisplayName?.trim() || "",
          connectedAt: ms.connectedAt?.trim() || "",
          connectedByUserId: ms.connectedByUserId?.trim() || "",
          tokenJson: ms.tokenJson || "",
          tokenExpiresAt: ms.tokenExpiresAt?.trim() || "",
          lastRefreshedAt: ms.lastRefreshedAt?.trim() || "",
          lastError: ms.lastError?.trim() || "",
          lastErrorAt: ms.lastErrorAt?.trim() || "",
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
    if (key === "microsoft_mail") {
      return buildMicrosoftMailPublicView(value as MicrosoftMailSettings) as unknown as Record<
        string,
        unknown
      >;
    }
    const copy = { ...value } as Record<string, unknown>;
    const secretFields: Record<Exclude<SettingKey, "microsoft_mail">, string[]> = {
      llm: ["apiKey"],
      mp2rss: ["feedKey"],
      delivery: ["webhookBearerToken", "wecomBotSecret"],
      oidc: ["clientSecret"],
    };
    for (const field of secretFields[key as Exclude<SettingKey, "microsoft_mail">]) {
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
      return {
        webhookUrl: typeof parsed.webhookUrl === "string" ? parsed.webhookUrl : base.webhookUrl,
        webhookBearerToken:
          typeof parsed.webhookBearerToken === "string"
            ? parsed.webhookBearerToken
            : base.webhookBearerToken,
        wecomBotId: typeof parsed.wecomBotId === "string" ? parsed.wecomBotId : base.wecomBotId,
        wecomBotSecret:
          typeof parsed.wecomBotSecret === "string" ? parsed.wecomBotSecret : base.wecomBotSecret,
        wecomDefaultChatId:
          typeof parsed.wecomDefaultChatId === "string"
            ? parsed.wecomDefaultChatId
            : base.wecomDefaultChatId,
        wecomSendMode:
          parsed.wecomSendMode === "markdown"
            ? "markdown"
            : parsed.wecomSendMode === "file"
              ? "file"
              : base.wecomSendMode,
      };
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
      webhookUrl: patch.webhookUrl !== undefined ? patch.webhookUrl.trim() : current.webhookUrl,
      webhookBearerToken: patch.webhookBearerToken || current.webhookBearerToken,
      wecomBotId: patch.wecomBotId !== undefined ? patch.wecomBotId.trim() : current.wecomBotId,
      wecomBotSecret: patch.wecomBotSecret?.trim() || current.wecomBotSecret,
      wecomDefaultChatId:
        patch.wecomDefaultChatId !== undefined
          ? patch.wecomDefaultChatId.trim()
          : current.wecomDefaultChatId,
      wecomSendMode:
        patch.wecomSendMode === "markdown"
          ? "markdown"
          : patch.wecomSendMode === "file"
            ? "file"
            : current.wecomSendMode || "file",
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

  async clearTenantWeComBot(
    tenantId: string,
    updatedByUserId?: string | null,
  ): Promise<DeliverySettings> {
    const current = await this.getTenantDelivery(tenantId);
    const next: DeliverySettings = {
      ...current,
      wecomBotId: "",
      wecomBotSecret: "",
      wecomDefaultChatId: "",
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

  async getTenantReportPrompts(tenantId: string): Promise<ReportPromptSettingsView> {
    const raw = await this.loadRawTenantReportPrompts(tenantId);
    return this.buildReportPromptView(raw);
  }

  async updateTenantReportPrompts(
    tenantId: string,
    patch: UpdateTenantReportPromptsPatch,
    updatedByUserId?: string | null,
  ): Promise<ReportPromptSettingsView> {
    const raw = await this.loadRawTenantReportPrompts(tenantId);
    const currentView = this.buildReportPromptView(raw);
    const customTemplates = currentView.templates.filter((item) => !item.builtin);
    const templateById = new Map(currentView.templates.map((item) => [item.id, item]));
    const nextConfigs = this.cloneConfigsMap(currentView.configs);

    for (const reportType of REPORT_TYPES) {
      const configPatch = patch.configs?.[reportType];
      if (configPatch) {
        const currentEntry = nextConfigs[reportType];
        const nextMode = configPatch.mode === "template" ? "template" : "fulltext";
        const nextTemplateValues =
          configPatch.templateValues !== undefined
            ? sanitizeTemplateValues(configPatch.templateValues)
            : currentEntry.templateValues;
        const nextFulltext =
          configPatch.fulltext !== undefined
            ? this.sanitizeReportPromptValue(reportType, configPatch.fulltext)
            : patch[reportType] !== undefined
              ? this.sanitizeReportPromptValue(reportType, patch[reportType])
              : currentEntry.fulltext;

        if (nextMode === "template") {
          const requestedTemplateId =
            typeof configPatch.templateId === "string" && configPatch.templateId.trim()
              ? configPatch.templateId.trim()
              : currentEntry.templateId || DEFAULT_BUILTIN_TEMPLATE_ID;
          if (!templateById.has(requestedTemplateId)) {
            throw new BadRequestException("指定的提示词模板不存在");
          }
          nextConfigs[reportType] = {
            mode: "template",
            fulltext: nextFulltext,
            templateId: requestedTemplateId,
            templateValues: nextTemplateValues,
          };
        } else {
          const nextTemplateId =
            configPatch.templateId !== undefined
              ? configPatch.templateId && templateById.has(configPatch.templateId)
                ? configPatch.templateId
                : null
              : currentEntry.templateId;
          nextConfigs[reportType] = {
            mode: "fulltext",
            fulltext: nextFulltext,
            templateId: nextTemplateId,
            templateValues: nextTemplateValues,
          };
        }
      } else if (patch[reportType] !== undefined) {
        nextConfigs[reportType] = {
          ...nextConfigs[reportType],
          mode: "fulltext",
          fulltext: this.sanitizeReportPromptValue(reportType, patch[reportType]),
        };
      }
    }

    const persisted = this.buildStoredReportPrompts(nextConfigs, currentView.profiles, customTemplates);
    await this.saveRawTenantReportPrompts(tenantId, persisted, updatedByUserId);
    return this.buildReportPromptView(persisted);
  }

  async createTenantReportPromptProfile(
    tenantId: string,
    input: UpsertReportPromptProfileInput,
    updatedByUserId?: string | null,
  ): Promise<{ profile: ReportPromptProfile; settings: ReportPromptSettingsView }> {
    const raw = await this.loadRawTenantReportPrompts(tenantId);
    const currentView = this.buildReportPromptView(raw);
    const customTemplates = currentView.templates.filter((item) => !item.builtin);
    if (currentView.profiles.length >= MAX_REPORT_PROMPT_PROFILES) {
      throw new BadRequestException(`每个工作空间最多创建 ${MAX_REPORT_PROMPT_PROFILES} 个报告系统提示词`);
    }

    const templateById = new Map(currentView.templates.map((item) => [item.id, item]));
    const nowIso = new Date().toISOString();
    const profile = this.buildValidatedProfile(createId("rpp"), input, templateById, nowIso, nowIso);
    const nextProfiles = [...currentView.profiles, profile];
    const persisted = this.buildStoredReportPrompts(currentView.configs, nextProfiles, customTemplates);
    await this.saveRawTenantReportPrompts(tenantId, persisted, updatedByUserId);
    const settings = this.buildReportPromptView(persisted);
    return {
      profile: settings.profiles.find((item) => item.id === profile.id) ?? profile,
      settings,
    };
  }

  async updateTenantReportPromptProfile(
    tenantId: string,
    profileId: string,
    input: UpsertReportPromptProfileInput,
    updatedByUserId?: string | null,
  ): Promise<{ profile: ReportPromptProfile; settings: ReportPromptSettingsView }> {
    const raw = await this.loadRawTenantReportPrompts(tenantId);
    const currentView = this.buildReportPromptView(raw);
    const customTemplates = currentView.templates.filter((item) => !item.builtin);
    const index = currentView.profiles.findIndex((item) => item.id === profileId);
    if (index === -1) {
      throw new NotFoundException("报告系统提示词不存在");
    }

    const templateById = new Map(currentView.templates.map((item) => [item.id, item]));
    const existing = currentView.profiles[index];
    const nowIso = new Date().toISOString();
    const profile = this.buildValidatedProfile(
      profileId,
      input,
      templateById,
      existing.createdAt ?? nowIso,
      nowIso,
      existing,
    );
    const nextProfiles = currentView.profiles.map((item, idx) => (idx === index ? profile : item));
    const persisted = this.buildStoredReportPrompts(currentView.configs, nextProfiles, customTemplates);
    await this.saveRawTenantReportPrompts(tenantId, persisted, updatedByUserId);
    const settings = this.buildReportPromptView(persisted);
    return {
      profile: settings.profiles.find((item) => item.id === profileId) ?? profile,
      settings,
    };
  }

  async deleteTenantReportPromptProfile(
    tenantId: string,
    profileId: string,
    updatedByUserId?: string | null,
  ): Promise<{ deleted: true; settings: ReportPromptSettingsView }> {
    const raw = await this.loadRawTenantReportPrompts(tenantId);
    const currentView = this.buildReportPromptView(raw);
    const customTemplates = currentView.templates.filter((item) => !item.builtin);
    const target = currentView.profiles.find((item) => item.id === profileId);
    if (!target) {
      throw new NotFoundException("报告系统提示词不存在");
    }

    await this.db.query(
      `DELETE FROM report_schedules
       WHERE tenant_id = $1 AND prompt_id = $2`,
      [tenantId, profileId],
    );

    const nextProfiles = currentView.profiles.filter((item) => item.id !== profileId);
    const persisted = this.buildStoredReportPrompts(currentView.configs, nextProfiles, customTemplates);
    await this.saveRawTenantReportPrompts(tenantId, persisted, updatedByUserId);
    return {
      deleted: true,
      settings: this.buildReportPromptView(persisted),
    };
  }

  async createTenantReportPromptTemplate(
    tenantId: string,
    input: UpsertReportPromptTemplateInput,
    updatedByUserId?: string | null,
  ): Promise<{ template: ReportPromptTemplate; settings: ReportPromptSettingsView }> {
    const raw = await this.loadRawTenantReportPrompts(tenantId);
    const currentView = this.buildReportPromptView(raw);
    const customTemplates = currentView.templates.filter((item) => !item.builtin);
    if (customTemplates.length >= MAX_CUSTOM_PROMPT_TEMPLATES) {
      throw new BadRequestException(`每个工作空间最多创建 ${MAX_CUSTOM_PROMPT_TEMPLATES} 个自定义提示词模板`);
    }

    const template = this.buildValidatedCustomTemplate(createId("ptpl"), input);
    const nextCustomTemplates = [...customTemplates, template];
    const persisted = this.buildStoredReportPrompts(
      currentView.configs,
      currentView.profiles,
      nextCustomTemplates,
    );
    await this.saveRawTenantReportPrompts(tenantId, persisted, updatedByUserId);
    return {
      template,
      settings: this.buildReportPromptView(persisted),
    };
  }

  async updateTenantReportPromptTemplate(
    tenantId: string,
    templateId: string,
    input: UpsertReportPromptTemplateInput,
    updatedByUserId?: string | null,
  ): Promise<{ template: ReportPromptTemplate; settings: ReportPromptSettingsView }> {
    if (BUILTIN_REPORT_PROMPT_TEMPLATES.some((item) => item.id === templateId)) {
      throw new BadRequestException("系统预置模板不可直接修改，请复制为自定义模板后再编辑");
    }
    const raw = await this.loadRawTenantReportPrompts(tenantId);
    const currentView = this.buildReportPromptView(raw);
    const customTemplates = currentView.templates.filter((item) => !item.builtin);
    const index = customTemplates.findIndex((item) => item.id === templateId);
    if (index === -1) {
      throw new NotFoundException("提示词模板不存在");
    }

    const template = this.buildValidatedCustomTemplate(templateId, input);
    const nextCustomTemplates = customTemplates.map((item, idx) => (idx === index ? template : item));
    const persisted = this.buildStoredReportPrompts(
      currentView.configs,
      currentView.profiles,
      nextCustomTemplates,
    );
    await this.saveRawTenantReportPrompts(tenantId, persisted, updatedByUserId);
    return {
      template,
      settings: this.buildReportPromptView(persisted),
    };
  }

  async deleteTenantReportPromptTemplate(
    tenantId: string,
    templateId: string,
    updatedByUserId?: string | null,
  ): Promise<{ deleted: true; settings: ReportPromptSettingsView }> {
    if (BUILTIN_REPORT_PROMPT_TEMPLATES.some((item) => item.id === templateId)) {
      throw new BadRequestException("系统预置模板不可删除");
    }
    const raw = await this.loadRawTenantReportPrompts(tenantId);
    const currentView = this.buildReportPromptView(raw);
    const customTemplates = currentView.templates.filter((item) => !item.builtin);
    const target = customTemplates.find((item) => item.id === templateId);
    if (!target) {
      throw new NotFoundException("提示词模板不存在");
    }

    const nextConfigs = this.cloneConfigsMap(currentView.configs);
    for (const reportType of REPORT_TYPES) {
      if (nextConfigs[reportType].templateId === templateId) {
        if (nextConfigs[reportType].mode === "template") {
          const snapshot = renderReportPromptTemplate(target, reportType, nextConfigs[reportType].templateValues);
          nextConfigs[reportType] = {
            mode: "fulltext",
            fulltext: this.sanitizeReportPromptValue(reportType, snapshot),
            templateId: null,
            templateValues: {},
          };
        } else {
          nextConfigs[reportType] = {
            ...nextConfigs[reportType],
            templateId: null,
            templateValues: {},
          };
        }
      }
    }

    const nextProfiles: ReportPromptProfile[] = currentView.profiles.map((profile) => {
      if (profile.templateId !== templateId) return profile;
      if (profile.mode === "template") {
        const snapshot = renderReportPromptTemplate(target, profile.reportType, profile.templateValues);
        return {
          ...profile,
          mode: "fulltext",
          fulltext: snapshot || buildDefaultReportSystemPrompt(profile.reportType),
          templateId: null,
          templateValues: {},
          renderedPrompt: snapshot || buildDefaultReportSystemPrompt(profile.reportType),
          updatedAt: new Date().toISOString(),
        };
      }
      return {
        ...profile,
        templateId: null,
        templateValues: {},
      };
    });

    const nextCustomTemplates = customTemplates.filter((item) => item.id !== templateId);
    const persisted = this.buildStoredReportPrompts(nextConfigs, nextProfiles, nextCustomTemplates);
    await this.saveRawTenantReportPrompts(tenantId, persisted, updatedByUserId);
    return {
      deleted: true,
      settings: this.buildReportPromptView(persisted),
    };
  }

  private cloneConfigsMap(configs: Record<ReportType, ReportPromptEntryConfig>): Record<ReportType, ReportPromptEntryConfig> {
    const out = {} as Record<ReportType, ReportPromptEntryConfig>;
    for (const reportType of REPORT_TYPES) {
      out[reportType] = {
        ...configs[reportType],
        templateValues: { ...configs[reportType].templateValues },
      };
    }
    return out;
  }

  private async loadRawTenantReportPrompts(tenantId: string): Promise<StoredReportPromptSettings | null> {
    const result = await this.db.query<{ value: StoredReportPromptSettings | null }>(
      "SELECT value FROM tenant_settings WHERE tenant_id = $1 AND key = 'report_prompts'",
      [tenantId],
    );
    return result.rowCount ? result.rows[0]?.value ?? null : null;
  }

  private async saveRawTenantReportPrompts(
    tenantId: string,
    payload: StoredReportPromptSettings,
    updatedByUserId?: string | null,
  ) {
    await this.db.query(
      `INSERT INTO tenant_settings(tenant_id, key, value, updated_by_user_id, updated_at)
       VALUES ($1, 'report_prompts', $2::jsonb, $3, now())
       ON CONFLICT(tenant_id, key)
       DO UPDATE SET value = EXCLUDED.value, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`,
      [tenantId, JSON.stringify(payload), updatedByUserId ?? null],
    );
  }

  private buildValidatedProfile(
    id: string,
    input: UpsertReportPromptProfileInput,
    templateById: Map<string, ReportPromptTemplate>,
    createdAt: string,
    updatedAt: string,
    existing?: ReportPromptProfile,
  ): ReportPromptProfile {
    const name = input.name?.trim().slice(0, 80) ?? "";
    if (!name) throw new BadRequestException("请填写报告提示词名称");
    const reportType: ReportType = (REPORT_TYPES as readonly string[]).includes(input.reportType)
      ? input.reportType
      : "daily";
    const groupIds = this.sanitizeGroupIds(input.groupIds);
    const description = input.description?.trim().slice(0, 240) ?? "";
    const mode: ReportPromptMode = input.mode === "template" ? "template" : "fulltext";
    const templateValues = sanitizeTemplateValues(input.templateValues);
    const cleanedFulltext = normalizeCustomSystemPrompt(input.fulltext)?.slice(0, REPORT_SYSTEM_PROMPT_MAX_LENGTH) ?? "";
    // 方案级投递配置：显式传入（包括空数组）即覆盖；未传则保留已有配置，兼容旧客户端。
    const deliveryChannels =
      input.deliveryChannels !== undefined
        ? this.sanitizeDeliveryChannels(input.deliveryChannels)
        : existing?.deliveryChannels;
    const deliveryRecipients =
      input.deliveryRecipients !== undefined
        ? this.sanitizeDeliveryRecipients(input.deliveryRecipients)
        : existing?.deliveryRecipients;
    const periodScope =
      this.sanitizePeriodScope(input.periodScope) ?? existing?.periodScope;
    const deliveryFields: Pick<
      ReportPromptProfile,
      "deliveryChannels" | "deliveryRecipients" | "periodScope"
    > = {
      ...(deliveryChannels !== undefined ? { deliveryChannels } : {}),
      ...(deliveryRecipients !== undefined ? { deliveryRecipients } : {}),
      ...(periodScope !== undefined ? { periodScope } : {}),
    };

    if (mode === "template") {
      const templateId = input.templateId?.trim() || DEFAULT_BUILTIN_TEMPLATE_ID;
      const template = templateById.get(templateId);
      if (!template) throw new BadRequestException("指定的提示词模板不存在");
      const renderedPrompt =
        renderReportPromptTemplate(template, reportType, templateValues) ||
        buildDefaultReportSystemPrompt(reportType);
      return {
        id,
        name,
        description,
        reportType,
        groupIds,
        mode: "template",
        fulltext: cleanedFulltext,
        templateId,
        templateValues,
        renderedPrompt,
        ...deliveryFields,
        createdAt,
        updatedAt,
      };
    }

    const fulltext = cleanedFulltext || buildDefaultReportSystemPrompt(reportType);
    const optionalTemplateId =
      input.templateId?.trim() && templateById.has(input.templateId.trim()) ? input.templateId.trim() : null;
    return {
      id,
      name,
      description,
      reportType,
      groupIds,
      mode: "fulltext",
      fulltext,
      templateId: optionalTemplateId,
      templateValues,
      renderedPrompt: fulltext,
      ...deliveryFields,
      createdAt,
      updatedAt,
    };
  }

  private sanitizeDeliveryChannels(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const allowed = new Set(["wecom", "email", "webhook"]);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const cleaned = item.trim();
      if (!allowed.has(cleaned) || seen.has(cleaned)) continue;
      seen.add(cleaned);
      out.push(cleaned);
    }
    return out;
  }

  private sanitizeDeliveryRecipients(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const cleaned = item.trim().slice(0, 320);
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      out.push(cleaned);
      if (out.length >= 100) break;
    }
    return out;
  }

  private sanitizePeriodScope(raw: unknown): ReportPeriodScope | undefined {
    return raw === "current" || raw === "previous" ? raw : undefined;
  }

  private sanitizeGroupIds(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const cleaned = item.trim().slice(0, 40);
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      out.push(cleaned);
      if (out.length >= 50) break;
    }
    return out;
  }

  private buildValidatedCustomTemplate(id: string, input: UpsertReportPromptTemplateInput): ReportPromptTemplate {
    const name = input.name?.trim().slice(0, 80) ?? "";
    if (!name) throw new BadRequestException("请填写报告提示词名称");
    const content = input.content?.trim().slice(0, REPORT_SYSTEM_PROMPT_MAX_LENGTH) ?? "";
    if (!content) throw new BadRequestException("请填写提示词正文内容");
    const description = input.description?.trim().slice(0, 240) ?? "";
    const kind: ReportPromptMode = input.kind === "fulltext" ? "fulltext" : "template";
    return {
      id,
      name,
      description,
      kind,
      content,
      fields: kind === "fulltext" ? [] : normalizeTemplateFields(content, input.fields),
      builtin: false,
      updatedAt: new Date().toISOString(),
    };
  }

  private buildStoredReportPrompts(
    configs: Record<ReportType, ReportPromptEntryConfig>,
    profiles: ReportPromptProfile[],
    customTemplates: ReportPromptTemplate[],
  ): StoredReportPromptSettings {
    const preview = this.buildReportPromptView({ configs, profiles, customTemplates });
    return {
      daily: preview.prompts.daily,
      weekly: preview.prompts.weekly,
      monthly: preview.prompts.monthly,
      quarterly: preview.prompts.quarterly,
      yearly: preview.prompts.yearly,
      configs: preview.configs,
      profiles: preview.profiles,
      customTemplates,
    };
  }

  private sanitizeStoredProfiles(
    raw: unknown,
    templateById: Map<string, ReportPromptTemplate>,
  ): ReportPromptProfile[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const list: ReportPromptProfile[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const candidate = item as Partial<ReportPromptProfile>;
      const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
      const name = typeof candidate.name === "string" ? candidate.name.trim().slice(0, 80) : "";
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      const reportType: ReportType = (REPORT_TYPES as readonly string[]).includes(String(candidate.reportType))
        ? (candidate.reportType as ReportType)
        : "daily";
      const description =
        typeof candidate.description === "string" ? candidate.description.trim().slice(0, 240) : "";
      const candidateTemplateId =
        typeof candidate.templateId === "string" && templateById.has(candidate.templateId)
          ? candidate.templateId
          : null;
      const templateValues = sanitizeTemplateValues(candidate.templateValues);
      const mode: ReportPromptMode =
        candidate.mode === "template" && candidateTemplateId ? "template" : "fulltext";
      const fulltext =
        normalizeCustomSystemPrompt(candidate.fulltext)?.slice(0, REPORT_SYSTEM_PROMPT_MAX_LENGTH) ?? "";
      const renderedPrompt =
        mode === "template" && candidateTemplateId
          ? renderReportPromptTemplate(templateById.get(candidateTemplateId)!, reportType, templateValues) ||
            buildDefaultReportSystemPrompt(reportType)
          : fulltext || buildDefaultReportSystemPrompt(reportType);
      const deliveryChannels = Array.isArray(candidate.deliveryChannels)
        ? this.sanitizeDeliveryChannels(candidate.deliveryChannels)
        : undefined;
      const deliveryRecipients = Array.isArray(candidate.deliveryRecipients)
        ? this.sanitizeDeliveryRecipients(candidate.deliveryRecipients)
        : undefined;
      const periodScope = this.sanitizePeriodScope(candidate.periodScope);
      list.push({
        id,
        name,
        description,
        reportType,
        groupIds: this.sanitizeGroupIds(candidate.groupIds),
        mode,
        fulltext: mode === "fulltext" ? renderedPrompt : fulltext,
        templateId: candidateTemplateId,
        templateValues,
        renderedPrompt,
        ...(deliveryChannels !== undefined ? { deliveryChannels } : {}),
        ...(deliveryRecipients !== undefined ? { deliveryRecipients } : {}),
        ...(periodScope !== undefined ? { periodScope } : {}),
        ...(typeof candidate.createdAt === "string" ? { createdAt: candidate.createdAt } : {}),
        ...(typeof candidate.updatedAt === "string" ? { updatedAt: candidate.updatedAt } : {}),
      });
      if (list.length >= MAX_REPORT_PROMPT_PROFILES) break;
    }
    return list;
  }

  private sanitizeStoredCustomTemplates(raw: unknown): ReportPromptTemplate[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>(BUILTIN_REPORT_PROMPT_TEMPLATES.map((item) => item.id));
    const list: ReportPromptTemplate[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const candidate = item as Partial<ReportPromptTemplate>;
      const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
      const name = typeof candidate.name === "string" ? candidate.name.trim().slice(0, 80) : "";
      const content =
        typeof candidate.content === "string"
          ? candidate.content.trim().slice(0, REPORT_SYSTEM_PROMPT_MAX_LENGTH)
          : "";
      if (!id || !name || !content || seen.has(id)) continue;
      seen.add(id);
      const kind: ReportPromptMode = candidate.kind === "fulltext" ? "fulltext" : "template";
      list.push({
        id,
        name,
        description: typeof candidate.description === "string" ? candidate.description.trim().slice(0, 240) : "",
        kind,
        content,
        fields:
          kind === "fulltext"
            ? []
            : normalizeTemplateFields(content, Array.isArray(candidate.fields) ? candidate.fields : undefined),
        builtin: false,
        ...(typeof candidate.updatedAt === "string" ? { updatedAt: candidate.updatedAt } : {}),
      });
      if (list.length >= MAX_CUSTOM_PROMPT_TEMPLATES) break;
    }
    return list;
  }

  private sanitizeReportPromptValue(reportType: ReportType, raw: unknown): string {
    const cleaned = normalizeCustomSystemPrompt(raw);
    if (!cleaned) return "";
    const trimmed = cleaned.slice(0, REPORT_SYSTEM_PROMPT_MAX_LENGTH);
    return trimmed === DEFAULT_REPORT_SYSTEM_PROMPTS[reportType] ? "" : trimmed;
  }

  private buildReportPromptView(raw: StoredReportPromptSettings | null | undefined): ReportPromptSettingsView {
    const source = raw && typeof raw === "object" ? raw : {};
    const customTemplates = this.sanitizeStoredCustomTemplates(source.customTemplates);
    const templates: ReportPromptTemplate[] = [
      ...BUILTIN_REPORT_PROMPT_TEMPLATES.map((item) => ({
        ...item,
        fields: item.fields.map((field) => ({
          ...field,
          ...(field.options ? { options: [...field.options] } : {}),
        })),
      })),
      ...customTemplates,
    ];
    const templateById = new Map(templates.map((item) => [item.id, item]));

    const configs = {} as Record<ReportType, ReportPromptEntryConfig>;
    const prompts = {} as ReportPromptSettings;
    const effective = {} as ReportPromptSettings;
    const customized = {} as Record<ReportType, boolean>;

    for (const reportType of REPORT_TYPES) {
      const rawEntry = source.configs?.[reportType];
      const fallbackFulltext = this.sanitizeReportPromptValue(reportType, source[reportType]);
      const fulltext =
        rawEntry?.fulltext !== undefined
          ? this.sanitizeReportPromptValue(reportType, rawEntry.fulltext)
          : fallbackFulltext;
      const candidateTemplateId =
        typeof rawEntry?.templateId === "string" && templateById.has(rawEntry.templateId)
          ? rawEntry.templateId
          : null;
      const templateValues = sanitizeTemplateValues(rawEntry?.templateValues);
      const mode = rawEntry?.mode === "template" && candidateTemplateId ? "template" : "fulltext";

      configs[reportType] = {
        mode,
        fulltext,
        templateId: candidateTemplateId,
        templateValues,
      };

      if (mode === "template" && candidateTemplateId) {
        const rendered = renderReportPromptTemplate(
          templateById.get(candidateTemplateId)!,
          reportType,
          templateValues,
        );
        const resolved = rendered || DEFAULT_REPORT_SYSTEM_PROMPTS[reportType];
        effective[reportType] = resolved;
        prompts[reportType] = resolved === DEFAULT_REPORT_SYSTEM_PROMPTS[reportType] ? "" : resolved;
        customized[reportType] = true;
      } else {
        prompts[reportType] = fulltext;
        effective[reportType] = fulltext || DEFAULT_REPORT_SYSTEM_PROMPTS[reportType];
        customized[reportType] = Boolean(fulltext);
      }
    }

    let profiles: ReportPromptProfile[];
    if (Array.isArray(source.profiles)) {
      profiles = this.sanitizeStoredProfiles(source.profiles, templateById);
    } else {
      // One-time seamless migration for workspaces that configured legacy per-type slots before multi-profiles
      profiles = [];
      for (const reportType of REPORT_TYPES) {
        if (!customized[reportType]) continue;
        const entry = configs[reportType];
        profiles.push({
          id: `rpp_legacy_${reportType}`,
          name: `自定义${REPORT_TYPE_LABELS[reportType]}`,
          description: "由原工作空间默认提示词自动迁移",
          reportType,
          groupIds: [],
          mode: entry.mode,
          fulltext: entry.mode === "fulltext" ? effective[reportType] : entry.fulltext,
          templateId: entry.templateId,
          templateValues: { ...entry.templateValues },
          renderedPrompt: effective[reportType],
        });
      }
    }

    return {
      profiles,
      templates,
      defaults: { ...DEFAULT_REPORT_SYSTEM_PROMPTS },
      prompts,
      effective,
      customized,
      configs,
    };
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
    const [mp2rss, llm, delivery, oidc, microsoftMail] = await Promise.all([
      this.get("mp2rss"),
      this.get("llm"),
      tenantId ? this.getTenantDelivery(tenantId) : this.get("delivery"),
      this.get("oidc"),
      this.get("microsoft_mail"),
    ]);
    const microsoftMailConfigured = isMicrosoftMailReady(microsoftMail);
    return {
      mp2rssConfigured: Boolean(mp2rss.feedKey),
      mp2rssPollIntervalSec: mp2rss.pollIntervalSec,
      llmConfigured: Boolean(llm.apiKey),
      llmModel: llm.model || "",
      microsoftMailConfigured,
      microsoftMailEmail: microsoftMailConfigured ? microsoftMail.connectedEmail : "",
      deliveryConfigured: Boolean(
        microsoftMailConfigured ||
          delivery.webhookUrl ||
          (delivery.wecomBotId && delivery.wecomBotSecret),
      ),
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
