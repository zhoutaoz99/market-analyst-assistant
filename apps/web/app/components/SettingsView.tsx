"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import {
  copyTextToClipboard,
  DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
  formatPollIntervalPhrase,
} from "../lib/markdown";
import type {
  AdminServiceTokenTargetsResponse,
  DeliveryConfig,
  LlmConfig,
  MicrosoftMailConfig,
  MicrosoftMailSummary,
  Mp2RssConfig,
  OidcConfig,
  ReportPromptConfig,
} from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import { DeliverySettingsSection } from "./settings/DeliverySettingsSection";
import { LlmSettingsSection } from "./settings/LlmSettingsSection";
import { MicrosoftMailSettingsSection } from "./settings/MicrosoftMailSettingsSection";
import { Mp2RssSettingsSection } from "./settings/Mp2RssSettingsSection";
import { OidcSettingsSection } from "./settings/OidcSettingsSection";
import { ReportPromptsSettingsSection } from "./settings/ReportPromptsSettingsSection";
import { ServiceTokensSettingsSection } from "./settings/ServiceTokensSettingsSection";
import type { SettingsSectionId, TestResultState } from "./settings/types";
import { KeyIcon, MailIcon, ReportsIcon, SendIcon, ShieldIcon, SourcesIcon, SparkleIcon } from "./ui/Icons";
import { useToast } from "./ui/ToastProvider";

interface OidcTestResponse {
  status: string;
  message: string;
  issuer: string;
  keyCount: number;
  warnings?: string[];
}

interface SavedSnapshot {
  mp2rss: Mp2RssConfig;
  llm: LlmConfig;
  microsoftMail: MicrosoftMailConfig;
  delivery: DeliveryConfig;
  oidc: OidcConfig;
  adminEmpInput: string;
}

const DEFAULT_MP2RSS: Mp2RssConfig = {
  baseUrl: "https://mp2rss.bugcode.dev",
  feedKey: "",
  pollIntervalSec: DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
};

const DEFAULT_LLM: LlmConfig = {
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-5-mini",
  temperature: 0.2,
  maxDocuments: 40,
};

const DEFAULT_MICROSOFT_MAIL: MicrosoftMailConfig = {
  enabled: false,
  cloud: "global",
  tenantId: "",
  clientId: "",
  clientSecret: "",
  hasClientSecret: false,
  secretExpiresOn: "",
  secretExpired: false,
  redirectUri: "",
  expectedSenderEmail: "",
  saveToSentItems: false,
  connected: false,
  connectedEmail: "",
  connectedDisplayName: "",
  connectedAt: "",
  tokenExpiresAt: "",
  lastRefreshedAt: "",
  lastError: "",
  lastErrorAt: "",
  ready: false,
};

const DEFAULT_DELIVERY: DeliveryConfig = {
  webhookUrl: "",
  webhookBearerToken: "",
  wecomBotId: "",
  wecomBotSecret: "",
  wecomDefaultChatId: "",
  wecomSendMode: "file",
};

const DEFAULT_OIDC: OidcConfig = {
  enabled: false,
  issuer: "",
  clientId: "",
  clientSecret: "",
  isPublic: false,
  tokenEndpointAuthMethod: "client_secret_basic",
  redirectUri: "",
  postLogoutRedirectUri: "",
  scopes: "openid profile email employee",
  allowJit: true,
  requireEmployeeNo: true,
  adminEmployeeNos: [],
  localLoginEnabled: true,
  sessionTtlHours: 8,
  buttonLabel: "使用 wec-work 统一认证登录",
  autoRedirect: false,
};

function normalizeOidcCompare(config: OidcConfig) {
  return {
    enabled: config.enabled,
    issuer: config.issuer,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    isPublic: config.isPublic,
    tokenEndpointAuthMethod: config.tokenEndpointAuthMethod,
    redirectUri: config.redirectUri,
    postLogoutRedirectUri: config.postLogoutRedirectUri,
    scopes: config.scopes,
    allowJit: config.allowJit,
    requireEmployeeNo: config.requireEmployeeNo,
    localLoginEnabled: config.localLoginEnabled,
    sessionTtlHours: config.sessionTtlHours,
    buttonLabel: config.buttonLabel,
    autoRedirect: config.autoRedirect,
  };
}

function normalizeMicrosoftMailCompare(config: MicrosoftMailConfig) {
  return {
    enabled: config.enabled,
    cloud: config.cloud,
    tenantId: config.tenantId,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    secretExpiresOn: config.secretExpiresOn,
    redirectUri: config.redirectUri,
    expectedSenderEmail: config.expectedSenderEmail,
    saveToSentItems: config.saveToSentItems,
  };
}

function toMicrosoftMailSummary(config: MicrosoftMailConfig): MicrosoftMailSummary {
  return {
    enabled: Boolean(config.enabled),
    configured: Boolean(
      config.tenantId.trim() &&
        config.clientId.trim() &&
        (config.hasClientSecret || config.clientSecret.trim()),
    ),
    connected: Boolean(config.connected),
    ready: Boolean(config.ready),
    secretExpired: Boolean(config.secretExpired),
    connectedEmail: config.connectedEmail ?? "",
    connectedDisplayName: config.connectedDisplayName ?? "",
    lastError: config.lastError ?? "",
  };
}

export function SettingsView() {
  const { refreshShell, isPlatformAdmin, currentTenant, hasPermission, navigate } = useAppShell();
  const { toast } = useToast();

  const canWriteReports = hasPermission("reports:write");
  const canManageDelivery = hasPermission("settings:manage");
  const canManageTokens = hasPermission("tokens:manage");
  const canAccessTokens = canManageTokens || isPlatformAdmin;
  const allowedSections = useMemo<SettingsSectionId[]>(() => {
    const sections: SettingsSectionId[] = [];
    if (isPlatformAdmin) sections.push("mp2rss", "llm", "microsoft-mail");
    if (canWriteReports) sections.push("prompts");
    if (canManageDelivery) sections.push("delivery");
    if (canAccessTokens) sections.push("tokens");
    if (isPlatformAdmin) sections.push("oidc");
    return sections;
  }, [canAccessTokens, canManageDelivery, canWriteReports, isPlatformAdmin]);

  const [activeSection, setActiveSection] = useState<SettingsSectionId>(
    () => allowedSections[0] ?? "delivery",
  );
  const [loaded, setLoaded] = useState(false);
  const [activeTokenCount, setActiveTokenCount] = useState<number | null>(null);
  const [adminTotalActiveTokens, setAdminTotalActiveTokens] = useState<number | null>(null);
  const [tokenDeepLink, setTokenDeepLink] = useState<{ userId?: string; tenantId?: string }>({});

  const [mp2rss, setMp2Rss] = useState<Mp2RssConfig>(DEFAULT_MP2RSS);
  const [llm, setLlm] = useState<LlmConfig>(DEFAULT_LLM);
  const [microsoftMail, setMicrosoftMail] = useState<MicrosoftMailConfig>(DEFAULT_MICROSOFT_MAIL);
  const [microsoftMailSummary, setMicrosoftMailSummary] = useState<MicrosoftMailSummary | null>(null);
  const [msMailCallbackBanner, setMsMailCallbackBanner] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [promptConfig, setPromptConfig] = useState<ReportPromptConfig | null>(null);
  const [delivery, setDelivery] = useState<DeliveryConfig>(DEFAULT_DELIVERY);
  const [oidc, setOidc] = useState<OidcConfig>(DEFAULT_OIDC);
  const [adminEmpInput, setAdminEmpInput] = useState("");
  const [saved, setSaved] = useState<SavedSnapshot>({
    mp2rss: DEFAULT_MP2RSS,
    llm: DEFAULT_LLM,
    microsoftMail: DEFAULT_MICROSOFT_MAIL,
    delivery: DEFAULT_DELIVERY,
    oidc: DEFAULT_OIDC,
    adminEmpInput: "",
  });
  const [siteOrigin, setSiteOrigin] = useState("");

  const [busy, setBusy] = useState("");
  const [showSecrets, setShowSecrets] = useState({
    feedKey: false,
    apiKey: false,
    msMailSecret: false,
    webhookToken: false,
    wecomSecret: false,
    oidcSecret: false,
  });
  const [testResults, setTestResults] = useState<{
    mp2rss?: TestResultState;
    llm?: TestResultState;
    oidc?: TestResultState;
  }>({});

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);

    if (typeof window !== "undefined") {
      setSiteOrigin(window.location.origin);
      const searchParams = new URLSearchParams(window.location.search);
      const tabParam = searchParams.get("tab");
      const userIdParam = searchParams.get("userId")?.trim() || undefined;
      const tenantIdParam = searchParams.get("tenantId")?.trim() || undefined;
      const msMailStatus = searchParams.get("ms_mail_status")?.trim();
      const msMailEmail = searchParams.get("ms_mail_email")?.trim();
      const msMailError = searchParams.get("ms_mail_error")?.trim();
      if (msMailStatus === "connected") {
        const msg = msMailEmail
          ? `微软统一发件账号（${msMailEmail}）已授权绑定成功，全平台邮件投递已就绪。`
          : "微软统一发件账号已授权绑定成功。";
        setMsMailCallbackBanner({ ok: true, message: msg });
        toast(msg);
      } else if (msMailError) {
        setMsMailCallbackBanner({ ok: false, message: msMailError });
        toast(msMailError, "error");
      }
      if (userIdParam || tenantIdParam) {
        setTokenDeepLink({ userId: userIdParam, tenantId: tenantIdParam });
      }
      if (tabParam && allowedSections.includes(tabParam as SettingsSectionId)) {
        setActiveSection(tabParam as SettingsSectionId);
        if (msMailStatus || msMailError) {
          window.history.replaceState(null, "", `/settings?tab=${tabParam}`);
        }
      } else if ((userIdParam || tenantIdParam) && allowedSections.includes("tokens")) {
        setActiveSection("tokens");
      } else if (allowedSections.length > 0) {
        const fallback = allowedSections[0];
        setActiveSection(fallback);
        if (tabParam || msMailStatus || msMailError) {
          window.history.replaceState(null, "", `/settings?tab=${fallback}`);
        }
      }
    }

    const requests: [
      Promise<Mp2RssConfig | null>,
      Promise<LlmConfig | null>,
      Promise<MicrosoftMailConfig | null>,
      Promise<MicrosoftMailSummary | null>,
      Promise<ReportPromptConfig | null>,
      Promise<DeliveryConfig | null>,
      Promise<OidcConfig | null>,
      Promise<{ items: Array<{ status: string }> } | null>,
      Promise<AdminServiceTokenTargetsResponse | null>,
    ] = [
      isPlatformAdmin ? api<Mp2RssConfig>("/v1/settings/mp2rss") : Promise.resolve(null),
      isPlatformAdmin ? api<LlmConfig>("/v1/settings/llm") : Promise.resolve(null),
      isPlatformAdmin ? api<MicrosoftMailConfig>("/v1/settings/microsoft-mail") : Promise.resolve(null),
      canManageDelivery
        ? api<MicrosoftMailSummary>("/v1/settings/microsoft-mail/summary").catch(() => null)
        : Promise.resolve(null),
      canWriteReports ? api<ReportPromptConfig>("/v1/reports/prompts") : Promise.resolve(null),
      canManageDelivery
        ? api<DeliveryConfig>("/v1/tenants/current/settings/delivery")
        : Promise.resolve(null),
      isPlatformAdmin ? api<OidcConfig>("/v1/settings/oidc") : Promise.resolve(null),
      canManageTokens
        ? api<{ items: Array<{ status: string }> }>("/v1/service-tokens").catch(() => null)
        : Promise.resolve(null),
      isPlatformAdmin
        ? api<AdminServiceTokenTargetsResponse>("/v1/admin/service-tokens/targets").catch(() => null)
        : Promise.resolve(null),
    ];

    Promise.all(requests)
      .then(([m, l, ms, msSummary, p, d, o, tok, adminTargets]) => {
        if (cancelled) return;
        const nextMp2Rss = m
          ? { ...DEFAULT_MP2RSS, ...m, pollIntervalSec: m.pollIntervalSec ?? DEFAULT_MP2RSS_POLL_INTERVAL_SEC }
          : DEFAULT_MP2RSS;
        const nextLlm = l ?? DEFAULT_LLM;
        const nextMicrosoftMail = ms ? { ...DEFAULT_MICROSOFT_MAIL, ...ms } : DEFAULT_MICROSOFT_MAIL;
        const nextDelivery = d ? { ...DEFAULT_DELIVERY, ...d } : DEFAULT_DELIVERY;
        const nextOidc = o ?? DEFAULT_OIDC;
        const nextAdminInput = (nextOidc.adminEmployeeNos ?? []).join(", ");
        setMp2Rss(nextMp2Rss);
        setLlm(nextLlm);
        setMicrosoftMail(nextMicrosoftMail);
        setMicrosoftMailSummary(msSummary ?? (ms ? toMicrosoftMailSummary(nextMicrosoftMail) : null));
        setPromptConfig(p);
        setDelivery(nextDelivery);
        setOidc(nextOidc);
        setAdminEmpInput(nextAdminInput);
        setActiveTokenCount(
          tok ? (tok.items ?? []).filter((item) => item.status === "active").length : null,
        );
        setAdminTotalActiveTokens(adminTargets ? adminTargets.stats.total_active_tokens : null);
        setSaved({
          mp2rss: nextMp2Rss,
          llm: nextLlm,
          microsoftMail: nextMicrosoftMail,
          delivery: nextDelivery,
          oidc: nextOidc,
          adminEmpInput: nextAdminInput,
        });
        setLoaded(true);
      })
      .catch((error: Error) => {
        if (cancelled) return;
        toast(error.message, "error");
        setLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [allowedSections, canManageDelivery, canManageTokens, canWriteReports, currentTenant?.id, isPlatformAdmin, toast]);

  const effectiveSection: SettingsSectionId = allowedSections.includes(activeSection)
    ? activeSection
    : (allowedSections[0] ?? "delivery");

  function selectSection(next: SettingsSectionId) {
    if (!allowedSections.includes(next)) return;
    setActiveSection(next);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `/settings?tab=${next}`);
      document.querySelector(".main-scroll")?.scrollTo({ top: 0 });
    }
  }

  async function save<T>(
    event: FormEvent,
    key: SettingsSectionId,
    label: string,
    value: T,
    onSaved: (next: T) => void,
  ) {
    event.preventDefault();
    if (!allowedSections.includes(key)) return;
    setBusy(key);
    try {
      const endpoint =
        key === "delivery"
          ? "/v1/tenants/current/settings/delivery"
          : key === "prompts"
            ? "/v1/reports/prompts"
            : `/v1/settings/${key}`;
      const next = await api<T>(endpoint, {
        method: "PUT",
        body: JSON.stringify(value),
      });
      onSaved(next);
      toast(key === "prompts" ? `${label}已保存` : `${label}配置已安全加密保存`);
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function saveOidc(event: FormEvent) {
    const parsedAdminNos = Array.from(
      new Set(
        adminEmpInput
          .split(/[\s,;，；]+/)
          .map((item) => item.trim().toUpperCase())
          .filter(Boolean),
      ),
    );
    const payload: OidcConfig = {
      ...oidc,
      adminEmployeeNos: parsedAdminNos,
      tokenEndpointAuthMethod: oidc.isPublic ? "none" : oidc.tokenEndpointAuthMethod,
    };
    await save(event, "oidc", "wec-work 统一认证", payload, (next) => {
      const nextAdminInput = (next.adminEmployeeNos ?? []).join(", ");
      setOidc(next);
      setAdminEmpInput(nextAdminInput);
      setSaved((curr) => ({ ...curr, oidc: next, adminEmpInput: nextAdminInput }));
    });
  }

  async function testConnection(key: "mp2rss" | "llm" | "oidc", path: string, label: string) {
    if (!isPlatformAdmin) return;
    setBusy(`test-${key}`);
    const started = performance.now();
    try {
      const result = await api<OidcTestResponse>(path, { method: "POST" });
      const latencyMs = Math.round(performance.now() - started);
      const ok = result.status === "healthy" || result.status === "ok";
      setTestResults((curr) => ({
        ...curr,
        [key]: { ok, message: result.message, latencyMs, warnings: result.warnings },
      }));
      toast(`${label}：${result.message}`, ok ? "ok" : "error");
    } catch (error) {
      const msg = (error as Error).message;
      setTestResults((curr) => ({ ...curr, [key]: { ok: false, message: msg } }));
      toast(`${label}：${msg}`, "error");
    } finally {
      setBusy("");
    }
  }

  async function copyText(text: string, label: string) {
    if (!text) return;
    try {
      await copyTextToClipboard(text);
      toast(`已复制${label}`);
    } catch {
      toast("浏览器拒绝访问剪贴板，请手动复制", "error");
    }
  }

  const dirtyMap = useMemo<Record<SettingsSectionId, boolean>>(() => {
    if (!loaded) {
      return {
        mp2rss: false,
        llm: false,
        "microsoft-mail": false,
        prompts: false,
        delivery: false,
        tokens: false,
        oidc: false,
      };
    }
    return {
      mp2rss:
        isPlatformAdmin &&
        (mp2rss.baseUrl !== saved.mp2rss.baseUrl ||
          mp2rss.feedKey !== saved.mp2rss.feedKey ||
          mp2rss.pollIntervalSec !== saved.mp2rss.pollIntervalSec),
      llm:
        isPlatformAdmin &&
        (llm.baseUrl !== saved.llm.baseUrl ||
          llm.apiKey !== saved.llm.apiKey ||
          llm.model !== saved.llm.model ||
          llm.temperature !== saved.llm.temperature ||
          llm.maxDocuments !== saved.llm.maxDocuments),
      "microsoft-mail":
        isPlatformAdmin &&
        JSON.stringify(normalizeMicrosoftMailCompare(microsoftMail)) !==
          JSON.stringify(normalizeMicrosoftMailCompare(saved.microsoftMail)),
      prompts: false,
      delivery:
        canManageDelivery &&
        (delivery.webhookUrl !== saved.delivery.webhookUrl ||
          delivery.webhookBearerToken !== saved.delivery.webhookBearerToken ||
          delivery.wecomBotId !== saved.delivery.wecomBotId ||
          delivery.wecomBotSecret !== saved.delivery.wecomBotSecret ||
          delivery.wecomDefaultChatId !== saved.delivery.wecomDefaultChatId ||
          (delivery.wecomSendMode ?? "file") !== (saved.delivery.wecomSendMode ?? "file")),
      tokens: false,
      oidc:
        isPlatformAdmin &&
        (JSON.stringify(normalizeOidcCompare(oidc)) !== JSON.stringify(normalizeOidcCompare(saved.oidc)) ||
          adminEmpInput !== saved.adminEmpInput),
    };
  }, [
    adminEmpInput,
    canManageDelivery,
    delivery,
    isPlatformAdmin,
    llm,
    loaded,
    microsoftMail,
    mp2rss,
    oidc,
    saved,
  ]);

  const promptProfileCount = promptConfig?.profiles.length ?? 0;
  const promptTemplateCount = promptConfig?.templates.length ?? 0;

  const wecomConfigured = Boolean(
    delivery.wecomBotId && (delivery.hasWecomBotSecret || delivery.wecomBotSecret),
  );
  const msMailReady = Boolean(microsoftMailSummary?.ready || microsoftMail.ready);
  const msMailConfigured = Boolean(
    microsoftMail.tenantId.trim() &&
      microsoftMail.clientId.trim() &&
      (microsoftMail.hasClientSecret || microsoftMail.clientSecret.trim()),
  );
  const deliveryReady = Boolean(msMailReady || delivery.webhookUrl || wecomConfigured);
  const oidcReady = Boolean(
    oidc.enabled &&
      oidc.issuer &&
      oidc.clientId &&
      oidc.redirectUri &&
      (oidc.isPublic || oidc.hasClientSecret || oidc.clientSecret),
  );

  const allNavItems: Array<{
    id: SettingsSectionId;
    label: string;
    summary: string;
    icon: React.ComponentType<{ width?: number; height?: number }>;
    statusText: string;
    tone: "emerald" | "amber" | "crimson" | "neutral";
    adminOnly?: boolean;
  }> = [
    {
      id: "mp2rss",
      label: "Mp2RSS 数据源",
      summary: `${mp2rss.baseUrl.replace(/^https?:\/\//, "") || "公众号订阅接口"} · ${formatPollIntervalPhrase(mp2rss.pollIntervalSec)}${
        testResults.mp2rss?.latencyMs ? ` · ${testResults.mp2rss.latencyMs}ms` : ""
      }`,
      icon: SourcesIcon,
      statusText: !loaded
        ? "加载中"
        : dirtyMap.mp2rss
          ? "未保存"
          : testResults.mp2rss
            ? testResults.mp2rss.ok
              ? "连通正常"
              : "连接异常"
            : mp2rss.hasFeedKey
              ? "已配置"
              : "未配置",
      tone: !loaded
        ? "neutral"
        : dirtyMap.mp2rss
          ? "amber"
          : testResults.mp2rss
            ? testResults.mp2rss.ok
              ? "emerald"
              : "crimson"
            : mp2rss.hasFeedKey
              ? "emerald"
              : "amber",
      adminOnly: true,
    },
    {
      id: "llm",
      label: "大语言模型",
      summary: `${llm.model || "未指定模型"}${
        testResults.llm?.latencyMs ? ` · ${testResults.llm.latencyMs}ms` : ""
      }`,
      icon: SparkleIcon,
      statusText: !loaded
        ? "加载中"
        : dirtyMap.llm
          ? "未保存"
          : testResults.llm
            ? testResults.llm.ok
              ? "连通正常"
              : "连接异常"
            : llm.hasApiKey
              ? "已配置"
              : "未配置",
      tone: !loaded
        ? "neutral"
        : dirtyMap.llm
          ? "amber"
          : testResults.llm
            ? testResults.llm.ok
              ? "emerald"
              : "crimson"
            : llm.hasApiKey
              ? "emerald"
              : "amber",
      adminOnly: true,
    },
    {
      id: "microsoft-mail",
      label: "微软统一邮件",
      summary: microsoftMail.connectedEmail || "平台统一发件 · Graph OAuth",
      icon: MailIcon,
      statusText: !loaded
        ? "加载中"
        : dirtyMap["microsoft-mail"]
          ? "未保存"
          : microsoftMail.secretExpired
            ? "密钥到期"
            : microsoftMail.ready
              ? "已就绪"
              : microsoftMail.connected
                ? "未启用"
                : msMailConfigured
                  ? "待授权"
                  : "未配置",
      tone: !loaded
        ? "neutral"
        : dirtyMap["microsoft-mail"]
          ? "amber"
          : microsoftMail.secretExpired || microsoftMail.lastError
            ? "crimson"
            : microsoftMail.ready
              ? "emerald"
              : microsoftMail.connected || msMailConfigured
                ? "amber"
                : "neutral",
      adminOnly: true,
    },
    {
      id: "prompts",
      label: "研报系统提示词",
      summary:
        promptProfileCount > 0
          ? `${promptProfileCount} 套报告方案 · ${promptTemplateCount} 条报告提示词`
          : `在报告中心统一配置与管理`,
      icon: ReportsIcon,
      statusText: !loaded
        ? "加载中"
        : promptProfileCount > 0
          ? `${promptProfileCount} 套方案`
          : "待配置",
      tone: !loaded
        ? "neutral"
        : promptProfileCount > 0
          ? "emerald"
          : "neutral",
    },
    {
      id: "delivery",
      label: "报告投递通道",
      summary:
        [
          wecomConfigured ? "企业微信" : "",
          msMailReady ? "微软邮件" : "",
          delivery.webhookUrl ? "Webhook" : "",
        ]
          .filter(Boolean)
          .join(" + ") || "企业微信与邮件",
      icon: SendIcon,
      statusText: !loaded
        ? "加载中"
        : dirtyMap.delivery
          ? "未保存"
          : deliveryReady
            ? "已配置"
            : "按需配置",
      tone: !loaded
        ? "neutral"
        : dirtyMap.delivery
          ? "amber"
          : deliveryReady
            ? "emerald"
            : "neutral",
    },
    {
      id: "tokens",
      label: "MCP 服务令牌",
      summary: isPlatformAdmin
        ? adminTotalActiveTokens !== null
          ? `全平台 ${adminTotalActiveTokens} 个有效 · 支持按用户代配`
          : "支持为全平台用户与空间配置令牌"
        : activeTokenCount !== null
          ? `Octop 数字员工接入 · ${activeTokenCount} 个有效`
          : "Octop 数字员工接入令牌",
      icon: KeyIcon,
      statusText: !loaded
        ? "加载中"
        : ((isPlatformAdmin ? adminTotalActiveTokens : activeTokenCount) ?? 0) > 0
          ? `${isPlatformAdmin ? adminTotalActiveTokens : activeTokenCount} 个有效`
          : "按需创建",
      tone: !loaded
        ? "neutral"
        : ((isPlatformAdmin ? adminTotalActiveTokens : activeTokenCount) ?? 0) > 0
          ? "emerald"
          : "neutral",
    },
    {
      id: "oidc",
      label: "wec-work 认证",
      summary: `${oidc.issuer ? oidc.issuer.replace(/^https?:\/\//, "") : "OIDC / SSO"}${
        testResults.oidc?.latencyMs ? ` · ${testResults.oidc.latencyMs}ms` : ""
      }`,
      icon: ShieldIcon,
      statusText: !loaded
        ? "加载中"
        : dirtyMap.oidc
          ? "未保存"
          : testResults.oidc
            ? testResults.oidc.ok
              ? "连通正常"
              : "连接异常"
            : oidcReady
              ? "已启用"
              : "未启用",
      tone: !loaded
        ? "neutral"
        : dirtyMap.oidc
          ? "amber"
          : testResults.oidc
            ? testResults.oidc.ok
              ? "emerald"
              : "crimson"
            : oidcReady
              ? "emerald"
              : "neutral",
      adminOnly: true,
    },
  ];

  const visibleNavItems = allNavItems.filter((item) => {
    if (item.adminOnly) return isPlatformAdmin;
    if (item.id === "prompts") return canWriteReports;
    if (item.id === "tokens") return canAccessTokens;
    return canManageDelivery;
  });
  const showModuleNav = visibleNavItems.length > 1;
  const workspaceLabel = currentTenant ? `「${currentTenant.name}」` : "当前工作空间";

  const activePanel = (
    <>
      {effectiveSection === "mp2rss" && isPlatformAdmin && (
        <Mp2RssSettingsSection
          value={mp2rss}
          onChange={setMp2Rss}
          onSubmit={(event) =>
            void save(event, "mp2rss", "Mp2RSS", mp2rss, (next) => {
              setMp2Rss(next);
              setSaved((curr) => ({ ...curr, mp2rss: next }));
            })
          }
          onReset={() => {
            setMp2Rss(saved.mp2rss);
            toast("已还原 Mp2RSS 未保存修改");
          }}
          onTest={() => void testConnection("mp2rss", "/v1/settings/mp2rss/test", "Mp2RSS 测试")}
          dirty={dirtyMap.mp2rss}
          busy={busy}
          showSecret={showSecrets.feedKey}
          onToggleSecret={() => setShowSecrets((s) => ({ ...s, feedKey: !s.feedKey }))}
          testResult={testResults.mp2rss}
        />
      )}

      {effectiveSection === "llm" && isPlatformAdmin && (
        <LlmSettingsSection
          value={llm}
          onChange={setLlm}
          onApplyPreset={(preset) => {
            setLlm((curr) => ({ ...curr, baseUrl: preset.baseUrl, model: preset.model }));
            toast(`已填充 ${preset.label} 推荐地址与模型`);
          }}
          onSubmit={(event) =>
            void save(event, "llm", "大语言模型", llm, (next) => {
              setLlm(next);
              setSaved((curr) => ({ ...curr, llm: next }));
            })
          }
          onReset={() => {
            setLlm(saved.llm);
            toast("已还原模型未保存修改");
          }}
          onTest={() => void testConnection("llm", "/v1/settings/llm/test", "LLM 测试")}
          dirty={dirtyMap.llm}
          busy={busy}
          showSecret={showSecrets.apiKey}
          onToggleSecret={() => setShowSecrets((s) => ({ ...s, apiKey: !s.apiKey }))}
          testResult={testResults.llm}
        />
      )}

      {effectiveSection === "microsoft-mail" && isPlatformAdmin && (
        <MicrosoftMailSettingsSection
          value={microsoftMail}
          savedValue={saved.microsoftMail}
          siteOrigin={siteOrigin}
          callbackBanner={msMailCallbackBanner}
          onDismissCallbackBanner={() => setMsMailCallbackBanner(null)}
          onChange={setMicrosoftMail}
          onSyncSaved={(next) => {
            const merged = { ...DEFAULT_MICROSOFT_MAIL, ...next };
            setMicrosoftMail(merged);
            setMicrosoftMailSummary(toMicrosoftMailSummary(merged));
            setSaved((curr) => ({ ...curr, microsoftMail: merged }));
            refreshShell();
          }}
          onCopy={(text, label) => void copyText(text, label)}
          onReset={() => {
            setMicrosoftMail(saved.microsoftMail);
            toast("已还原微软统一邮件未保存修改");
          }}
          dirty={dirtyMap["microsoft-mail"]}
          busy={busy}
          showSecret={showSecrets.msMailSecret}
          onToggleSecret={() => setShowSecrets((s) => ({ ...s, msMailSecret: !s.msMailSecret }))}
        />
      )}

      {effectiveSection === "prompts" && canWriteReports && promptConfig && (
        <ReportPromptsSettingsSection
          config={promptConfig}
          onNavigateToReports={(tab) => navigate("reports", { tab })}
        />
      )}

      {effectiveSection === "delivery" && canManageDelivery && (
        <DeliverySettingsSection
          value={delivery}
          microsoftMailSummary={microsoftMailSummary}
          isPlatformAdmin={isPlatformAdmin}
          onOpenMicrosoftMailSettings={
            isPlatformAdmin ? () => selectSection("microsoft-mail") : undefined
          }
          onChange={setDelivery}
          onSyncSaved={(next) => {
            const merged = { ...DEFAULT_DELIVERY, ...next };
            setDelivery(merged);
            setSaved((curr) => ({ ...curr, delivery: merged }));
            refreshShell();
          }}
          onSubmit={(event) =>
            void save(event, "delivery", `${workspaceLabel}投递通道`, delivery, (next) => {
              const merged = { ...DEFAULT_DELIVERY, ...next };
              setDelivery(merged);
              setSaved((curr) => ({ ...curr, delivery: merged }));
            })
          }
          onReset={() => {
            setDelivery(saved.delivery);
            toast("已还原投递通道未保存修改");
          }}
          dirty={dirtyMap.delivery}
          busy={busy}
          showWebhookToken={showSecrets.webhookToken}
          showWeComSecret={showSecrets.wecomSecret}
          onToggleWebhookToken={() => setShowSecrets((s) => ({ ...s, webhookToken: !s.webhookToken }))}
          onToggleWeComSecret={() => setShowSecrets((s) => ({ ...s, wecomSecret: !s.wecomSecret }))}
        />
      )}

      {effectiveSection === "tokens" && canAccessTokens && (
        <ServiceTokensSettingsSection
          workspaceLabel={workspaceLabel}
          currentTenantId={currentTenant?.id}
          currentTenantType={currentTenant?.type}
          isPlatformAdmin={isPlatformAdmin}
          canManageCurrentTenantTokens={canManageTokens}
          siteOrigin={siteOrigin}
          initialTargetUserId={tokenDeepLink.userId}
          initialTargetTenantId={tokenDeepLink.tenantId}
          onCopy={(text, label) => void copyText(text, label)}
          onActiveCountChange={setActiveTokenCount}
          onAdminTotalActiveChange={setAdminTotalActiveTokens}
        />
      )}

      {effectiveSection === "oidc" && isPlatformAdmin && (
        <OidcSettingsSection
          value={oidc}
          adminEmpInput={adminEmpInput}
          siteOrigin={siteOrigin}
          onChange={setOidc}
          onChangeAdminEmpInput={setAdminEmpInput}
          onCopy={(text, label) => void copyText(text, label)}
          onSubmit={(event) => void saveOidc(event)}
          onReset={() => {
            setOidc(saved.oidc);
            setAdminEmpInput(saved.adminEmpInput);
            toast("已还原统一认证未保存修改");
          }}
          onTest={() => void testConnection("oidc", "/v1/settings/oidc/test", "wec-work OIDC 测试")}
          dirty={dirtyMap.oidc}
          busy={busy}
          showSecret={showSecrets.oidcSecret}
          onToggleSecret={() => setShowSecrets((s) => ({ ...s, oidcSecret: !s.oidcSecret }))}
          testResult={testResults.oidc}
        />
      )}
    </>
  );

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <h2>{isPlatformAdmin ? "系统与空间配置" : "空间配置"}</h2>
          <p>
            {isPlatformAdmin ? (
              <>
                Mp2RSS、大模型、微软统一邮件与统一认证为<strong>平台级全局配置</strong>；研报系统提示词与工作空间投递通道（企业微信、Webhook）作用于当前工作空间{" "}
                <strong>{workspaceLabel}</strong>；MCP 服务令牌既支持本空间自助管理，也支持平台管理员集中为任意用户与工作空间配置。所有敏感密钥均经加密/哈希存储。
              </>
            ) : (
              <>
                当前管理工作空间 <strong>{workspaceLabel}</strong> 的研报系统提示词、报告投递通道与 MCP 服务令牌；平台数据源、大模型、微软统一发件邮箱与统一认证由平台超级管理员统一维护。
              </>
            )}
          </p>
        </div>
        <span className="badge badge-emerald" style={{ padding: "5px 12px", fontSize: 12.5 }}>
          <ShieldIcon width={14} height={14} />
          <span>{isPlatformAdmin ? "平台超级管理员 · AES-256-GCM" : "空间独立配置 · AES-256-GCM"}</span>
        </span>
      </div>

      {showModuleNav ? (
        <div className="settings-workbench">
          <nav className="settings-nav" role="tablist" aria-label="系统配置模块">
            {visibleNavItems.map((item) => {
              const Icon = item.icon;
              const active = effectiveSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  id={`settings-tab-${item.id}`}
                  aria-selected={active}
                  aria-controls={`settings-panel-${item.id}`}
                  className={`settings-nav-item ${active ? "active" : ""}`}
                  onClick={() => selectSection(item.id)}
                >
                  <span className="settings-nav-icon">
                    <Icon width={16} height={16} />
                  </span>
                  <span className="settings-nav-body">
                    <span className="settings-nav-title-row">
                      <strong>{item.label}</strong>
                      <span className={`settings-nav-status tone-${item.tone}`}>
                        <i className="settings-status-dot" />
                        {item.statusText}
                      </span>
                    </span>
                    <small>{item.summary}</small>
                  </span>
                </button>
              );
            })}
          </nav>

          <div
            className="settings-stage"
            role="tabpanel"
            id={`settings-panel-${effectiveSection}`}
            aria-labelledby={`settings-tab-${effectiveSection}`}
          >
            {activePanel}
          </div>
        </div>
      ) : (
        <div className="settings-stage">{activePanel}</div>
      )}
    </div>
  );
}
