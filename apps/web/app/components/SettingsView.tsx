"use client";

import { FormEvent, useEffect, useState } from "react";
import { api } from "../lib/api";

interface WeRssConfig {
  baseUrl: string; apiBasePath: string; accessKey: string; secretKey: string;
  requestTimeoutMs: number; hasAccessKey?: boolean; hasSecretKey?: boolean;
}
interface LlmConfig {
  baseUrl: string; apiKey: string; model: string; temperature: number;
  maxDocuments: number; hasApiKey?: boolean;
}
interface DeliveryConfig {
  smtpHost: string; smtpPort: number; smtpSecure: boolean; smtpUser: string;
  smtpPassword: string; mailFrom: string; webhookUrl: string; webhookBearerToken: string;
  hasSmtpPassword?: boolean; hasWebhookBearerToken?: boolean;
}

export function SettingsView() {
  const [werss, setWerss] = useState<WeRssConfig>({ baseUrl: "http://werss:8001", apiBasePath: "/api/v1/wx", accessKey: "", secretKey: "", requestTimeoutMs: 30000 });
  const [llm, setLlm] = useState<LlmConfig>({ baseUrl: "https://api.openai.com/v1", apiKey: "", model: "gpt-5-mini", temperature: 0.2, maxDocuments: 40 });
  const [delivery, setDelivery] = useState<DeliveryConfig>({ smtpHost: "", smtpPort: 465, smtpSecure: true, smtpUser: "", smtpPassword: "", mailFrom: "", webhookUrl: "", webhookBearerToken: "" });
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    Promise.all([
      api<WeRssConfig>("/v1/settings/werss"),
      api<LlmConfig>("/v1/settings/llm"),
      api<DeliveryConfig>("/v1/settings/delivery"),
    ]).then(([w, l, d]) => { setWerss(w); setLlm(l); setDelivery(d); })
      .catch((error: Error) => setMessage({ type: "error", text: error.message }));
  }, []);

  async function save<T>(event: FormEvent, key: string, value: T, setter: (next: T) => void) {
    event.preventDefault(); setBusy(key); setMessage(null);
    try {
      const next = await api<T>(`/v1/settings/${key}`, { method: "PUT", body: JSON.stringify(value) });
      setter(next); setMessage({ type: "ok", text: `${key === "llm" ? "LLM" : key === "werss" ? "WeRSS" : "投递"}配置已安全保存。` });
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
    finally { setBusy(""); }
  }

  async function test(path: string, label: string) {
    setBusy(`test-${label}`); setMessage(null);
    try {
      const result = await api<{ status: string; message: string }>(path, path.includes("llm") ? { method: "POST" } : undefined);
      setMessage({ type: result.status === "healthy" || result.status === "ok" ? "ok" : "error", text: `${label}：${result.message}` });
    } catch (error) { setMessage({ type: "error", text: `${label}：${(error as Error).message}` }); }
    finally { setBusy(""); }
  }

  return (
    <div className="page-stack settings-page">
      <section className="section-intro">
        <div><p className="eyebrow">CONFIGURATION</p><h2>连接你的数据源与模型</h2><p>敏感配置由服务端加密保存，API Key 不会返回浏览器。</p></div>
        <span className="secure-badge">◆ AES-256-GCM</span>
      </section>
      {message && <div className={`notice ${message.type}`}>{message.text}<button onClick={() => setMessage(null)}>×</button></div>}

      <form className="settings-card panel" onSubmit={(event) => void save(event, "llm", llm, setLlm)}>
        <div className="settings-card-head"><span className="settings-icon llm">AI</span><div><p className="eyebrow">OPENAI-COMPATIBLE</p><h3>大语言模型</h3><p>支持 OpenAI、DeepSeek、通义千问及其它兼容 Chat Completions 的服务。</p></div><button type="button" className="secondary" onClick={() => void test("/v1/settings/llm/test", "LLM 测试")} disabled={Boolean(busy)}>测试连接</button></div>
        <div className="settings-grid">
          <label className="wide"><span>API Base URL</span><input value={llm.baseUrl} onChange={(event) => setLlm({ ...llm, baseUrl: event.target.value })} placeholder="https://api.openai.com/v1" /></label>
          <label><span>模型名称</span><input value={llm.model} onChange={(event) => setLlm({ ...llm, model: event.target.value })} placeholder="gpt-5-mini" /></label>
          <label><span>API Key {llm.hasApiKey && <i className="configured">已配置</i>}</span><input type="password" value={llm.apiKey} onChange={(event) => setLlm({ ...llm, apiKey: event.target.value })} placeholder={llm.hasApiKey ? "留空则保持不变" : "sk-..."} /></label>
          <label><span>Temperature</span><input type="number" step="0.1" min="0" max="2" value={llm.temperature} onChange={(event) => setLlm({ ...llm, temperature: Number(event.target.value) })} /></label>
          <label><span>单次最多文章</span><input type="number" min="1" max="100" value={llm.maxDocuments} onChange={(event) => setLlm({ ...llm, maxDocuments: Number(event.target.value) })} /></label>
        </div>
        <div className="settings-actions"><small>保存后再测试连接，模型将用于后续日报、周报与月报。</small><button className="primary" disabled={busy === "llm"}>{busy === "llm" ? "保存中…" : "保存 LLM 配置"}</button></div>
      </form>

      <form className="settings-card panel" onSubmit={(event) => void save(event, "werss", werss, setWerss)}>
        <div className="settings-card-head"><span className="settings-icon source">微</span><div><p className="eyebrow">CONTENT PROVIDER</p><h3>WeRSS 数据源</h3><p>WeRSS 只负责发现与获取，文章会标准化保存到本系统 PostgreSQL。</p></div><button type="button" className="secondary" onClick={() => void test("/v1/providers/werss/health", "WeRSS 测试")} disabled={Boolean(busy)}>健康检查</button></div>
        <div className="settings-grid">
          <label className="wide"><span>服务地址</span><input value={werss.baseUrl} onChange={(event) => setWerss({ ...werss, baseUrl: event.target.value })} /></label>
          <label><span>API Base Path</span><input value={werss.apiBasePath} onChange={(event) => setWerss({ ...werss, apiBasePath: event.target.value })} /></label>
          <label><span>请求超时（毫秒）</span><input type="number" value={werss.requestTimeoutMs} onChange={(event) => setWerss({ ...werss, requestTimeoutMs: Number(event.target.value) })} /></label>
          <label><span>Access Key {werss.hasAccessKey && <i className="configured">已配置</i>}</span><input type="password" value={werss.accessKey} onChange={(event) => setWerss({ ...werss, accessKey: event.target.value })} placeholder={werss.hasAccessKey ? "留空则保持不变" : "Access Key"} /></label>
          <label><span>Secret Key {werss.hasSecretKey && <i className="configured">已配置</i>}</span><input type="password" value={werss.secretKey} onChange={(event) => setWerss({ ...werss, secretKey: event.target.value })} placeholder={werss.hasSecretKey ? "留空则保持不变" : "Secret Key"} /></label>
        </div>
        <div className="settings-actions"><small>首次启动请访问 <a href="http://localhost:8001" target="_blank" rel="noreferrer">localhost:8001 ↗</a> 扫码并创建 AK/SK。</small><button className="primary" disabled={busy === "werss"}>保存 WeRSS 配置</button></div>
      </form>

      <form className="settings-card panel" onSubmit={(event) => void save(event, "delivery", delivery, setDelivery)}>
        <div className="settings-card-head"><span className="settings-icon delivery">↗</span><div><p className="eyebrow">DELIVERY</p><h3>报告投递</h3><p>配置 SMTP 邮箱和/或一个接收 JSON 的 Webhook。</p></div></div>
        <div className="settings-grid">
          <label><span>SMTP Host</span><input value={delivery.smtpHost} onChange={(event) => setDelivery({ ...delivery, smtpHost: event.target.value })} placeholder="smtp.example.com" /></label>
          <label><span>SMTP Port</span><input type="number" value={delivery.smtpPort} onChange={(event) => setDelivery({ ...delivery, smtpPort: Number(event.target.value) })} /></label>
          <label><span>SMTP 用户名</span><input value={delivery.smtpUser} onChange={(event) => setDelivery({ ...delivery, smtpUser: event.target.value })} /></label>
          <label><span>SMTP 密码 {delivery.hasSmtpPassword && <i className="configured">已配置</i>}</span><input type="password" value={delivery.smtpPassword} onChange={(event) => setDelivery({ ...delivery, smtpPassword: event.target.value })} placeholder={delivery.hasSmtpPassword ? "留空则保持不变" : "Password"} /></label>
          <label><span>发件人</span><input value={delivery.mailFrom} onChange={(event) => setDelivery({ ...delivery, mailFrom: event.target.value })} placeholder="Market Brief <brief@example.com>" /></label>
          <label className="check-label"><input type="checkbox" checked={delivery.smtpSecure} onChange={(event) => setDelivery({ ...delivery, smtpSecure: event.target.checked })} /><span>启用 SMTP TLS/SSL</span></label>
          <label className="wide"><span>Webhook URL</span><input value={delivery.webhookUrl} onChange={(event) => setDelivery({ ...delivery, webhookUrl: event.target.value })} placeholder="https://..." /></label>
          <label className="wide"><span>Webhook Bearer Token {delivery.hasWebhookBearerToken && <i className="configured">已配置</i>}</span><input type="password" value={delivery.webhookBearerToken} onChange={(event) => setDelivery({ ...delivery, webhookBearerToken: event.target.value })} placeholder={delivery.hasWebhookBearerToken ? "留空则保持不变" : "可选"} /></label>
        </div>
        <div className="settings-actions"><small>具体收件人与渠道在报告计划中设置。</small><button className="primary" disabled={busy === "delivery"}>保存投递配置</button></div>
      </form>
    </div>
  );
}
