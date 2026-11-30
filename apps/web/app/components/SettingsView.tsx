"use client";

import { FormEvent, useEffect, useState } from "react";
import { api } from "../lib/api";
import type { DeliveryConfig, LlmConfig, Mp2RssConfig, OidcConfig } from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import { AlertIcon, CopyIcon, EyeIcon, EyeOffIcon, ShieldIcon } from "./ui/Icons";
import { useToast } from "./ui/ToastProvider";

interface TestResultState {
  ok: boolean;
  message: string;
  latencyMs?: number;
  warnings?: string[];
}

interface OidcTestResponse {
  status: string;
  message: string;
  issuer: string;
  keyCount: number;
  warnings?: string[];
}

const LLM_PRESETS = [
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-reasoner" },
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-5-mini" },
  { label: "通义千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
];

const DEFAULT_OIDC_CONFIG: OidcConfig = {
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

function isNonLocalhostHttp(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "http:" &&
      !["localhost", "127.0.0.1", "::1"].includes(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

export function SettingsView() {
  const { refreshShell } = useAppShell();
  const { toast } = useToast();

  const [mp2rss, setMp2Rss] = useState<Mp2RssConfig>({
    baseUrl: "https://mp2rss.bugcode.dev",
    feedKey: "",
  });
  const [llm, setLlm] = useState<LlmConfig>({
    baseUrl: "https://api.openai.com/v1",
    apiKey: "",
    model: "gpt-5-mini",
    temperature: 0.2,
    maxDocuments: 40,
  });
  const [delivery, setDelivery] = useState<DeliveryConfig>({
    smtpHost: "",
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: "",
    smtpPassword: "",
    mailFrom: "",
    webhookUrl: "",
    webhookBearerToken: "",
  });
  const [oidc, setOidc] = useState<OidcConfig>(DEFAULT_OIDC_CONFIG);
  const [adminEmpInput, setAdminEmpInput] = useState("");
  const [siteOrigin, setSiteOrigin] = useState("");

  const [busy, setBusy] = useState("");
  const [showSecrets, setShowSecrets] = useState({
    feedKey: false,
    apiKey: false,
    smtpPassword: false,
    webhookToken: false,
    oidcSecret: false,
  });
  const [testResults, setTestResults] = useState<{
    mp2rss?: TestResultState;
    llm?: TestResultState;
    oidc?: TestResultState;
  }>({});

  useEffect(() => {
    if (typeof window !== "undefined") {
      setSiteOrigin(window.location.origin);
    }
    Promise.all([
      api<Mp2RssConfig>("/v1/settings/mp2rss"),
      api<LlmConfig>("/v1/settings/llm"),
      api<DeliveryConfig>("/v1/settings/delivery"),
      api<OidcConfig>("/v1/settings/oidc"),
    ])
      .then(([m, l, d, o]) => {
        setMp2Rss(m);
        setLlm(l);
        setDelivery(d);
        setOidc(o);
        setAdminEmpInput((o.adminEmployeeNos ?? []).join(", "));
      })
      .catch((error: Error) => toast(error.message, "error"));
  }, [toast]);

  async function save<T>(
    event: FormEvent,
    key: "mp2rss" | "llm" | "delivery" | "oidc",
    label: string,
    value: T,
    setter: (next: T) => void,
  ) {
    event.preventDefault();
    setBusy(key);
    try {
      const next = await api<T>(`/v1/settings/${key}`, {
        method: "PUT",
        body: JSON.stringify(value),
      });
      setter(next);
      if (key === "oidc") {
        const nextOidc = next as unknown as OidcConfig;
        setAdminEmpInput((nextOidc.adminEmployeeNos ?? []).join(", "));
      }
      toast(`${label}配置已安全加密保存`);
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
    await save(event, "oidc", "wec-work 统一认证", payload, setOidc);
  }

  async function testConnection(key: "mp2rss" | "llm" | "oidc", path: string, label: string) {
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
      await navigator.clipboard.writeText(text);
      toast(`已复制${label}`);
    } catch {
      toast("浏览器拒绝访问剪贴板，请手动复制", "error");
    }
  }

  const deliveryReady = Boolean(delivery.smtpHost || delivery.webhookUrl);
  const oidcReady = Boolean(
    oidc.enabled &&
      oidc.issuer &&
      oidc.clientId &&
      oidc.redirectUri &&
      (oidc.isPublic || oidc.hasClientSecret || oidc.clientSecret),
  );
  const defaultCallbackUri = siteOrigin ? `${siteOrigin}/auth/callback` : "https://app.example.com/auth/callback";
  const defaultLogoutUri = siteOrigin ? `${siteOrigin}/logout/done` : "https://app.example.com/logout/done";
  const hasHttpWarning =
    isNonLocalhostHttp(oidc.issuer) ||
    isNonLocalhostHttp(oidc.redirectUri) ||
    isNonLocalhostHttp(oidc.postLogoutRedirectUri);

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <h2>系统配置</h2>
          <p>
            仅管理员可访问。所有敏感密钥在服务端经 <strong>AES-256-GCM</strong> 加密落盘，绝不以明文返回浏览器。
          </p>
        </div>
        <span className="badge badge-emerald" style={{ padding: "5px 12px", fontSize: 12.5 }}>
          <ShieldIcon width={14} height={14} />
          <span>仅管理员 · AES-256-GCM</span>
        </span>
      </div>

      {/* System Readiness Strip */}
      <section className="readiness-grid readiness-grid-4">
        <div className="readiness-card">
          <div>
            <strong style={{ display: "block", fontSize: 14 }}>Mp2RSS 数据源</strong>
            <small style={{ color: "var(--ink-3)" }}>
              {mp2rss.baseUrl.replace(/^https?:\/\//, "")}
              {testResults.mp2rss?.latencyMs ? ` · ${testResults.mp2rss.latencyMs}ms` : ""}
            </small>
          </div>
          <span
            className={`badge ${
              testResults.mp2rss
                ? testResults.mp2rss.ok
                  ? "badge-emerald"
                  : "badge-crimson"
                : mp2rss.hasFeedKey
                  ? "badge-emerald"
                  : "badge-amber"
            }`}
          >
            <i className="badge-dot" />
            {testResults.mp2rss
              ? testResults.mp2rss.ok
                ? "连通正常"
                : "连接异常"
              : mp2rss.hasFeedKey
                ? "已配置"
                : "未配置"}
          </span>
        </div>

        <div className="readiness-card">
          <div>
            <strong style={{ display: "block", fontSize: 14 }}>大语言模型 (LLM)</strong>
            <small style={{ color: "var(--ink-3)" }}>
              {llm.model || "未指定模型"}
              {testResults.llm?.latencyMs ? ` · ${testResults.llm.latencyMs}ms` : ""}
            </small>
          </div>
          <span
            className={`badge ${
              testResults.llm
                ? testResults.llm.ok
                  ? "badge-emerald"
                  : "badge-crimson"
                : llm.hasApiKey
                  ? "badge-emerald"
                  : "badge-amber"
            }`}
          >
            <i className="badge-dot" />
            {testResults.llm
              ? testResults.llm.ok
                ? "连通正常"
                : "连接异常"
              : llm.hasApiKey
                ? "已配置"
                : "未配置"}
          </span>
        </div>

        <div className="readiness-card">
          <div>
            <strong style={{ display: "block", fontSize: 14 }}>邮件 &amp; Webhook 投递</strong>
            <small style={{ color: "var(--ink-3)" }}>
              {[delivery.smtpHost ? "SMTP" : "", delivery.webhookUrl ? "Webhook" : ""].filter(Boolean).join(" + ") ||
                "尚未启用投递通道"}
            </small>
          </div>
          <span className={`badge ${deliveryReady ? "badge-emerald" : "badge-neutral"}`}>
            {deliveryReady && <i className="badge-dot" />}
            {deliveryReady ? "已配置" : "按需配置"}
          </span>
        </div>

        <div className="readiness-card">
          <div>
            <strong style={{ display: "block", fontSize: 14 }}>wec-work 统一认证</strong>
            <small style={{ color: "var(--ink-3)" }}>
              {oidc.issuer ? oidc.issuer.replace(/^https?:\/\//, "") : "OIDC Authorization Code"}
              {testResults.oidc?.latencyMs ? ` · ${testResults.oidc.latencyMs}ms` : ""}
            </small>
          </div>
          <span
            className={`badge ${
              testResults.oidc
                ? testResults.oidc.ok
                  ? "badge-emerald"
                  : "badge-crimson"
                : oidcReady
                  ? "badge-emerald"
                  : "badge-neutral"
            }`}
          >
            {(oidcReady || testResults.oidc) && <i className="badge-dot" />}
            {testResults.oidc
              ? testResults.oidc.ok
                ? "连通正常"
                : "连接异常"
              : oidcReady
                ? "已启用"
                : "未启用"}
          </span>
        </div>
      </section>

      {/* 1. Mp2RSS */}
      <form
        className="card"
        onSubmit={(event) => void save(event, "mp2rss", "Mp2RSS", mp2rss, setMp2Rss)}
      >
        <div className="card-head">
          <div>
            <h3>1. Mp2RSS 公众号数据源</h3>
            <p>用于管理整号订阅、增量拉取结构化 Markdown 正文与历史回补。</p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={Boolean(busy)}
            onClick={() => void testConnection("mp2rss", "/v1/settings/mp2rss/test", "Mp2RSS 测试")}
          >
            {busy === "test-mp2rss" ? "测试中…" : "测试连接"}
          </button>
        </div>

        <div className="card-body">
          {testResults.mp2rss && (
            <div
              className={`inline-alert ${testResults.mp2rss.ok ? "ok" : "error"}`}
              style={{ marginBottom: 14 }}
            >
              <span>
                {testResults.mp2rss.message}
                {testResults.mp2rss.latencyMs ? `（响应耗时 ${testResults.mp2rss.latencyMs}ms）` : ""}
              </span>
            </div>
          )}

          <div className="form-grid-2">
            <div>
              <label className="field-label" htmlFor="cfg-mp2rss-url">API Base URL</label>
              <input
                id="cfg-mp2rss-url"
                className="input"
                value={mp2rss.baseUrl}
                onChange={(event) => setMp2Rss({ ...mp2rss, baseUrl: event.target.value })}
                placeholder="https://mp2rss.bugcode.dev"
              />
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-mp2rss-key">
                <span>Feed 密钥</span>
                {mp2rss.hasFeedKey && <span className="badge badge-emerald">已配置</span>}
              </label>
              <div className="input-with-btn">
                <input
                  id="cfg-mp2rss-key"
                  className="input"
                  type={showSecrets.feedKey ? "text" : "password"}
                  value={mp2rss.feedKey}
                  onChange={(event) => setMp2Rss({ ...mp2rss, feedKey: event.target.value })}
                  placeholder={mp2rss.hasFeedKey ? "留空则保持当前加密密钥不变" : "Bearer Token / Feed Key"}
                />
                <button
                  type="button"
                  className="input-eye"
                  aria-label="切换密钥显示"
                  onClick={() => setShowSecrets((s) => ({ ...s, feedKey: !s.feedKey }))}
                >
                  {showSecrets.feedKey ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="card-foot">
          <small style={{ color: "var(--ink-3)", fontSize: 13 }}>
            密钥可在{" "}
            <a href="https://mp2rss.bugcode.dev" target="_blank" rel="noreferrer">
              mp2rss.bugcode.dev
            </a>{" "}
            控制台「账户设置」获取或重置，保存后再测试连接。
          </small>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "mp2rss"}>
            {busy === "mp2rss" ? "保存中…" : "保存 Mp2RSS 配置"}
          </button>
        </div>
      </form>

      {/* 2. LLM */}
      <form className="card" onSubmit={(event) => void save(event, "llm", "大语言模型", llm, setLlm)}>
        <div className="card-head">
          <div>
            <h3>2. 大语言模型（OpenAI-Compatible）</h3>
            <p>驱动文章自动 AI 摘要、智能报告助手多轮分析与定时研报生成。</p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={Boolean(busy)}
            onClick={() => void testConnection("llm", "/v1/settings/llm/test", "LLM 测试")}
          >
            {busy === "test-llm" ? "测试中…" : "测试连接"}
          </button>
        </div>

        <div className="card-body">
          {testResults.llm && (
            <div className={`inline-alert ${testResults.llm.ok ? "ok" : "error"}`} style={{ marginBottom: 14 }}>
              <span>
                {testResults.llm.message}
                {testResults.llm.latencyMs ? `（响应耗时 ${testResults.llm.latencyMs}ms）` : ""}
              </span>
            </div>
          )}

          <div className="preset-row">
            <span style={{ fontSize: 13, color: "var(--ink-3)", fontWeight: 600 }}>快捷预设：</span>
            {LLM_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className={`filter-pill ${llm.baseUrl === preset.baseUrl ? "active" : ""}`}
                onClick={() => {
                  setLlm((curr) => ({ ...curr, baseUrl: preset.baseUrl, model: preset.model }));
                  toast(`已填充 ${preset.label} 推荐地址与模型`);
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="form-grid-2">
            <div className="span-2">
              <label className="field-label" htmlFor="cfg-llm-url">API Base URL</label>
              <input
                id="cfg-llm-url"
                className="input"
                value={llm.baseUrl}
                onChange={(event) => setLlm({ ...llm, baseUrl: event.target.value })}
                placeholder="https://api.openai.com/v1"
              />
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-llm-model">模型名称</label>
              <input
                id="cfg-llm-model"
                className="input"
                value={llm.model}
                onChange={(event) => setLlm({ ...llm, model: event.target.value })}
                placeholder="gpt-5-mini / deepseek-reasoner"
              />
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-llm-key">
                <span>API Key</span>
                {llm.hasApiKey && <span className="badge badge-emerald">已配置</span>}
              </label>
              <div className="input-with-btn">
                <input
                  id="cfg-llm-key"
                  className="input"
                  type={showSecrets.apiKey ? "text" : "password"}
                  value={llm.apiKey}
                  onChange={(event) => setLlm({ ...llm, apiKey: event.target.value })}
                  placeholder={llm.hasApiKey ? "留空则保持当前加密密钥不变" : "sk-..."}
                />
                <button
                  type="button"
                  className="input-eye"
                  aria-label="切换 API Key 显示"
                  onClick={() => setShowSecrets((s) => ({ ...s, apiKey: !s.apiKey }))}
                >
                  {showSecrets.apiKey ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-llm-temp">Temperature（推荐 0.2 保持研报严谨）</label>
              <input
                id="cfg-llm-temp"
                className="input num"
                type="number"
                step="0.1"
                min={0}
                max={2}
                value={llm.temperature}
                onChange={(event) => setLlm({ ...llm, temperature: Number(event.target.value) })}
              />
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-llm-maxdocs">单次报告最大引用文章数</label>
              <input
                id="cfg-llm-maxdocs"
                className="input num"
                type="number"
                min={1}
                max={100}
                value={llm.maxDocuments}
                onChange={(event) => setLlm({ ...llm, maxDocuments: Number(event.target.value) })}
              />
            </div>
          </div>
        </div>

        <div className="card-foot">
          <small style={{ color: "var(--ink-3)", fontSize: 13 }}>
            保存后建议点击右上角「测试连接」验证模型响应可用性。
          </small>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "llm"}>
            {busy === "llm" ? "保存中…" : "保存模型配置"}
          </button>
        </div>
      </form>

      {/* 3. Delivery */}
      <form
        className="card"
        onSubmit={(event) => void save(event, "delivery", "投递通道", delivery, setDelivery)}
      >
        <div className="card-head">
          <div>
            <h3>3. 报告投递通道（SMTP &amp; Webhook）</h3>
            <p>为定时推送计划与报告手动投递/补发提供邮件和群机器人通道。</p>
          </div>
        </div>

        <div className="card-body form-grid-2">
          <div>
            <label className="field-label" htmlFor="cfg-smtp-host">SMTP Host</label>
            <input
              id="cfg-smtp-host"
              className="input"
              value={delivery.smtpHost}
              onChange={(event) => setDelivery({ ...delivery, smtpHost: event.target.value })}
              placeholder="smtp.example.com"
            />
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-smtp-port">SMTP Port</label>
            <input
              id="cfg-smtp-port"
              className="input num"
              type="number"
              value={delivery.smtpPort}
              onChange={(event) => setDelivery({ ...delivery, smtpPort: Number(event.target.value) })}
            />
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-smtp-user">SMTP 用户名</label>
            <input
              id="cfg-smtp-user"
              className="input"
              value={delivery.smtpUser}
              onChange={(event) => setDelivery({ ...delivery, smtpUser: event.target.value })}
            />
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-smtp-pass">
              <span>SMTP 密码</span>
              {delivery.hasSmtpPassword && <span className="badge badge-emerald">已配置</span>}
            </label>
            <div className="input-with-btn">
              <input
                id="cfg-smtp-pass"
                className="input"
                type={showSecrets.smtpPassword ? "text" : "password"}
                value={delivery.smtpPassword}
                onChange={(event) => setDelivery({ ...delivery, smtpPassword: event.target.value })}
                placeholder={delivery.hasSmtpPassword ? "留空则保持不变" : "Password / 授权码"}
              />
              <button
                type="button"
                className="input-eye"
                aria-label="切换 SMTP 密码显示"
                onClick={() => setShowSecrets((s) => ({ ...s, smtpPassword: !s.smtpPassword }))}
              >
                {showSecrets.smtpPassword ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-mail-from">发件人名称与邮箱</label>
            <input
              id="cfg-mail-from"
              className="input"
              value={delivery.mailFrom}
              onChange={(event) => setDelivery({ ...delivery, mailFrom: event.target.value })}
              placeholder="Market Brief <brief@example.com>"
            />
          </div>

          <div style={{ display: "flex", alignItems: "flex-end" }}>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={delivery.smtpSecure}
                onChange={(event) => setDelivery({ ...delivery, smtpSecure: event.target.checked })}
              />
              <span>启用 SMTP TLS / SSL 安全传输</span>
            </label>
          </div>

          <div className="span-2">
            <label className="field-label" htmlFor="cfg-webhook-url">
              Webhook URL（飞书 / 企业微信 / 自定义 JSON 接收端）
            </label>
            <input
              id="cfg-webhook-url"
              className="input"
              value={delivery.webhookUrl}
              onChange={(event) => setDelivery({ ...delivery, webhookUrl: event.target.value })}
              placeholder="https://..."
            />
          </div>

          <div className="span-2">
            <label className="field-label" htmlFor="cfg-webhook-token">
              <span>Webhook Bearer Token（可选）</span>
              {delivery.hasWebhookBearerToken && <span className="badge badge-emerald">已配置</span>}
            </label>
            <div className="input-with-btn">
              <input
                id="cfg-webhook-token"
                className="input"
                type={showSecrets.webhookToken ? "text" : "password"}
                value={delivery.webhookBearerToken}
                onChange={(event) => setDelivery({ ...delivery, webhookBearerToken: event.target.value })}
                placeholder={delivery.hasWebhookBearerToken ? "留空则保持不变" : "可选鉴权令牌"}
              />
              <button
                type="button"
                className="input-eye"
                aria-label="切换 Webhook Token 显示"
                onClick={() => setShowSecrets((s) => ({ ...s, webhookToken: !s.webhookToken }))}
              >
                {showSecrets.webhookToken ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
          </div>
        </div>

        <div className="card-foot">
          <small style={{ color: "var(--ink-3)", fontSize: 13 }}>
            具体邮件收件人与推送频率可在「报告中心 → 定时推送计划」中按需配置。
          </small>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "delivery"}>
            {busy === "delivery" ? "保存中…" : "保存投递配置"}
          </button>
        </div>
      </form>

      {/* 4. wec-work OIDC Unified Auth */}
      <form className="card" onSubmit={(event) => void saveOidc(event)}>
        <div className="card-head">
          <div>
            <h3>4. wec-work 统一认证（OIDC / SSO）</h3>
            <p>
              标准 OIDC Authorization Code + PKCE S256，服务端兑换 Token 与 JWKS 验签，严格按 OA 工号（<code>employee_no</code>）唯一映射平台账号。
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={Boolean(busy)}
            onClick={() => void testConnection("oidc", "/v1/settings/oidc/test", "wec-work OIDC 测试")}
          >
            {busy === "test-oidc" ? "检测中…" : "测试 Discovery & JWKS"}
          </button>
        </div>

        <div className="card-body">
          {testResults.oidc && (
            <div
              className={`inline-alert ${testResults.oidc.ok ? "ok" : "error"}`}
              style={{ marginBottom: 14, flexDirection: "column", alignItems: "flex-start" }}
            >
              <span>
                {testResults.oidc.message}
                {testResults.oidc.latencyMs ? `（响应耗时 ${testResults.oidc.latencyMs}ms）` : ""}
              </span>
              {testResults.oidc.warnings && testResults.oidc.warnings.length > 0 && (
                <small style={{ color: "var(--amber)", marginTop: 4 }}>
                  提醒：{testResults.oidc.warnings.join("；")}
                </small>
              )}
            </div>
          )}

          {hasHttpWarning && (
            <div className="inline-alert warn" style={{ marginBottom: 14 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <AlertIcon width={15} height={15} />
                检测到非 localhost 的 HTTP 地址：生产环境接入 wec-work 统一认证请务必使用 HTTPS。
              </span>
            </div>
          )}

          <div className="oidc-toggle-bar">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={oidc.enabled}
                onChange={(event) => setOidc({ ...oidc, enabled: event.target.checked })}
              />
              <strong>启用 wec-work 统一认证登录</strong>
            </label>
            <span className="badge badge-indigo">PKCE S256 · RS256 · JWKS 自动刷新</span>
          </div>

          <div className="form-grid-2">
            <div className="span-2">
              <label className="field-label" htmlFor="cfg-oidc-issuer">
                <span>Issuer URL</span>
                <span style={{ fontWeight: 400, color: "var(--ink-3)" }}>需与 Discovery 返回值完全一致</span>
              </label>
              <input
                id="cfg-oidc-issuer"
                className="input"
                value={oidc.issuer}
                onChange={(event) => setOidc({ ...oidc, issuer: event.target.value })}
                placeholder="https://work.example.com/idp"
              />
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-oidc-client-id">Client ID</label>
              <input
                id="cfg-oidc-client-id"
                className="input"
                value={oidc.clientId}
                onChange={(event) => setOidc({ ...oidc, clientId: event.target.value })}
                placeholder="app_7f3c9a1b2d4e5f60"
              />
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-oidc-client-type">客户端类型</label>
              <select
                id="cfg-oidc-client-type"
                className="select"
                value={oidc.isPublic ? "public" : "confidential"}
                onChange={(event) => {
                  const isPublic = event.target.value === "public";
                  setOidc({
                    ...oidc,
                    isPublic,
                    tokenEndpointAuthMethod: isPublic
                      ? "none"
                      : oidc.tokenEndpointAuthMethod === "none"
                        ? "client_secret_basic"
                        : oidc.tokenEndpointAuthMethod,
                  });
                }}
              >
                <option value="confidential">Confidential Client（服务端 Client Secret + PKCE S256）</option>
                <option value="public">Public Client（无 Secret，强制 PKCE S256）</option>
              </select>
            </div>

            {!oidc.isPublic && (
              <>
                <div>
                  <label className="field-label" htmlFor="cfg-oidc-secret">
                    <span>Client Secret</span>
                    {oidc.hasClientSecret && <span className="badge badge-emerald">已配置</span>}
                  </label>
                  <div className="input-with-btn">
                    <input
                      id="cfg-oidc-secret"
                      className="input"
                      type={showSecrets.oidcSecret ? "text" : "password"}
                      value={oidc.clientSecret}
                      onChange={(event) => setOidc({ ...oidc, clientSecret: event.target.value })}
                      placeholder={oidc.hasClientSecret ? "留空则保持当前加密 Secret 不变" : "wec-work 创建 Client 时的一次性 Secret"}
                    />
                    <button
                      type="button"
                      className="input-eye"
                      aria-label="切换 Client Secret 显示"
                      onClick={() => setShowSecrets((s) => ({ ...s, oidcSecret: !s.oidcSecret }))}
                    >
                      {showSecrets.oidcSecret ? <EyeOffIcon /> : <EyeIcon />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="field-label" htmlFor="cfg-oidc-auth-method">Token 端点认证方式</label>
                  <select
                    id="cfg-oidc-auth-method"
                    className="select"
                    value={oidc.tokenEndpointAuthMethod === "client_secret_post" ? "client_secret_post" : "client_secret_basic"}
                    onChange={(event) =>
                      setOidc({
                        ...oidc,
                        tokenEndpointAuthMethod: event.target.value as "client_secret_basic" | "client_secret_post",
                      })
                    }
                  >
                    <option value="client_secret_basic">client_secret_basic（HTTP Basic，推荐）</option>
                    <option value="client_secret_post">client_secret_post（表单参数）</option>
                  </select>
                </div>
              </>
            )}

            <div className="span-2">
              <label className="field-label" htmlFor="cfg-oidc-redirect">
                <span>回调地址（redirect_uri，需在 wec-work 精确注册）</span>
                <span className="inline-link-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => setOidc({ ...oidc, redirectUri: defaultCallbackUri })}
                  >
                    填入当前站点地址
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => void copyText(oidc.redirectUri || defaultCallbackUri, "回调地址")}
                  >
                    <CopyIcon width={12} height={12} />
                    复制
                  </button>
                </span>
              </label>
              <input
                id="cfg-oidc-redirect"
                className="input"
                value={oidc.redirectUri}
                onChange={(event) => setOidc({ ...oidc, redirectUri: event.target.value })}
                placeholder={defaultCallbackUri}
              />
            </div>

            <div className="span-2">
              <label className="field-label" htmlFor="cfg-oidc-post-logout">
                <span>全局登出回跳地址（post_logout_redirect_uri，可选）</span>
                <span className="inline-link-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => setOidc({ ...oidc, postLogoutRedirectUri: defaultLogoutUri })}
                  >
                    填入默认地址
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => void copyText(oidc.postLogoutRedirectUri || defaultLogoutUri, "登出回跳地址")}
                  >
                    <CopyIcon width={12} height={12} />
                    复制
                  </button>
                </span>
              </label>
              <input
                id="cfg-oidc-post-logout"
                className="input"
                value={oidc.postLogoutRedirectUri}
                onChange={(event) => setOidc({ ...oidc, postLogoutRedirectUri: event.target.value })}
                placeholder={defaultLogoutUri}
              />
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-oidc-scopes">Scopes（空格分隔）</label>
              <input
                id="cfg-oidc-scopes"
                className="input"
                value={oidc.scopes}
                onChange={(event) => setOidc({ ...oidc, scopes: event.target.value })}
                placeholder="openid profile email employee"
              />
              <small className="field-hint">至少包含 openid；按 OA 工号映射账号需包含 employee。</small>
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-oidc-ttl">本平台会话有效期（小时，推荐 ≤ 8）</label>
              <input
                id="cfg-oidc-ttl"
                className="input num"
                type="number"
                min={1}
                max={24}
                value={oidc.sessionTtlHours}
                onChange={(event) => setOidc({ ...oidc, sessionTtlHours: Number(event.target.value) })}
              />
              <small className="field-hint">短 TTL 兜底离职/停用回收，不直接复用 wec-work Access Token。</small>
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-oidc-admin-emps">管理员 OA 工号列表（逗号分隔）</label>
              <input
                id="cfg-oidc-admin-emps"
                className="input"
                value={adminEmpInput}
                onChange={(event) => setAdminEmpInput(event.target.value)}
                placeholder="如 W00001, W00002"
              />
              <small className="field-hint">首次 JIT 登录自动授予管理员角色；已有账号请在「用户与权限」调整。</small>
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-oidc-btn-label">登录页 SSO 按钮文案</label>
              <input
                id="cfg-oidc-btn-label"
                className="input"
                value={oidc.buttonLabel}
                onChange={(event) => setOidc({ ...oidc, buttonLabel: event.target.value })}
                placeholder="使用 wec-work 统一认证登录"
              />
            </div>

            <div className="span-2 oidc-checks-grid">
              <label className="check-card">
                <input
                  type="checkbox"
                  checked={oidc.allowJit}
                  onChange={(event) => setOidc({ ...oidc, allowJit: event.target.checked })}
                />
                <span>
                  <strong>允许首次登录自动建号（JIT）</strong>
                  <small style={{ display: "block", color: "var(--ink-3)", fontSize: 12 }}>
                    关闭后仅允许管理员在「用户与权限」按 OA 工号预置的账号登录
                  </small>
                </span>
              </label>

              <label className="check-card">
                <input
                  type="checkbox"
                  checked={oidc.requireEmployeeNo}
                  onChange={(event) => setOidc({ ...oidc, requireEmployeeNo: event.target.checked })}
                />
                <span>
                  <strong>强制要求 OA 工号（employee_no）</strong>
                  <small style={{ display: "block", color: "var(--ink-3)", fontSize: 12 }}>
                    推荐开启：没有 OA 工号的账号拒绝登录，避免身份漂移
                  </small>
                </span>
              </label>

              <label className="check-card">
                <input
                  type="checkbox"
                  checked={oidc.localLoginEnabled}
                  onChange={(event) => setOidc({ ...oidc, localLoginEnabled: event.target.checked })}
                />
                <span>
                  <strong>保留本地账号密码登录（灰度/回滚）</strong>
                  <small style={{ display: "block", color: "var(--ink-3)", fontSize: 12 }}>
                    灰度期推荐开启；如误关闭可通过环境变量 AUTH_FORCE_LOCAL_LOGIN=true 恢复
                  </small>
                </span>
              </label>

              <label className="check-card">
                <input
                  type="checkbox"
                  checked={oidc.autoRedirect}
                  onChange={(event) => setOidc({ ...oidc, autoRedirect: event.target.checked })}
                />
                <span>
                  <strong>进入登录页自动跳转 wec-work 认证</strong>
                  <small style={{ display: "block", color: "var(--ink-3)", fontSize: 12 }}>
                    已登录 wec-work 时可静默单点进入（访问 /login?local=1 可强制显示本地登录）
                  </small>
                </span>
              </label>
            </div>
          </div>
        </div>

        <div className="card-foot">
          <small style={{ color: "var(--ink-3)", fontSize: 13 }}>
            请先将上方 <code>redirect_uri</code> 提交给 wec-work 管理员创建 Client，保存后再点击「测试 Discovery &amp; JWKS」。
          </small>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "oidc"}>
            {busy === "oidc" ? "保存中…" : "保存统一认证配置"}
          </button>
        </div>
      </form>
    </div>
  );
}
