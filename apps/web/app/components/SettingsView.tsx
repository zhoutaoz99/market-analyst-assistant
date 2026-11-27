"use client";

import { FormEvent, useEffect, useState } from "react";
import { api } from "../lib/api";

interface Mp2RssConfig {
  baseUrl: string;
  feedKey: string;
  hasFeedKey?: boolean;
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

const sectionLabels: Record<string, string> = {
  mp2rss: "Mp2RSS",
  llm: "LLM",
  delivery: "投递",
};

export function SettingsView() {
  const [mp2rss, setMp2Rss] = useState<Mp2RssConfig>({ baseUrl: "https://mp2rss.bugcode.dev", feedKey: "" });
  const [llm, setLlm] = useState<LlmConfig>({ baseUrl: "https://api.openai.com/v1", apiKey: "", model: "gpt-5-mini", temperature: 0.2, maxDocuments: 40 });
  const [delivery, setDelivery] = useState<DeliveryConfig>({ smtpHost: "", smtpPort: 465, smtpSecure: true, smtpUser: "", smtpPassword: "", mailFrom: "", webhookUrl: "", webhookBearerToken: "" });
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    Promise.all([
      api<Mp2RssConfig>("/v1/settings/mp2rss"),
      api<LlmConfig>("/v1/settings/llm"),
      api<DeliveryConfig>("/v1/settings/delivery"),
    ]).then(([m, l, d]) => { setMp2Rss(m); setLlm(l); setDelivery(d); })
      .catch((error: Error) => setMessage({ type: "error", text: error.message }));
  }, []);

  async function save<T>(event: FormEvent, key: string, value: T, setter: (next: T) => void) {
    event.preventDefault(); setBusy(key); setMessage(null);
    try {
      const next = await api<T>(`/v1/settings/${key}`, { method: "PUT", body: JSON.stringify(value) });
      setter(next); setMessage({ type: "ok", text: `${sectionLabels[key] ?? key}配置已安全保存。` });
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
    finally { setBusy(""); }
  }

  async function test(path: string, label: string) {
    setBusy(`test-${label}`); setMessage(null);
    try {
      const result = await api<{ status: string; message: string }>(path, { method: "POST" });
      setMessage({ type: result.status === "healthy" || result.status === "ok" ? "ok" : "error", text: `${label}：${result.message}` });
    } catch (error) { setMessage({ type: "error", text: `${label}：${(error as Error).message}` }); }
    finally { setBusy(""); }
  }

  return (
    <div className="page-stack settings-page">
      <section className="section-intro">
        <div><p className="eyebrow">CONFIGURATION</p><h2>连接你的数据源与模型</h2><p>敏感配置由服务端加密保存，密钥不会返回浏览器。</p></div>
        <span className="secure-badge">◆ AES-256-GCM</span>
      </section>
      {message && <div className={`notice ${message.type}`}>{message.text}<button onClick={() => setMessage(null)}>×</button></div>}

      <form className="settings-card panel" onSubmit={(event) => void save(event, "mp2rss", mp2rss, setMp2Rss)}>
        <div className="settings-card-head">
          <span className="settings-icon source">MP</span>
          <div>
            <p className="eyebrow">WECHAT MP OPEN API</p>
            <h3>Mp2RSS 数据源</h3>
            <p>使用 Mp2RSS Open API 管理公众号订阅并拉取结构化 Markdown 正文。</p>
          </div>
          <button type="button" className="secondary" onClick={() => void test("/v1/settings/mp2rss/test", "Mp2RSS 测试")} disabled={Boolean(busy)}>测试连接</button>
        </div>
        <div className="settings-grid">
          <label><span>API Base URL</span><input value={mp2rss.baseUrl} onChange={(event) => setMp2Rss({ ...mp2rss, baseUrl: event.target.value })} placeholder="https://mp2rss.bugcode.dev" /></label>
          <label><span>Feed 密钥 {mp2rss.hasFeedKey && <i className="configured">已配置</i>}</span><input type="password" value={mp2rss.feedKey} onChange={(event) => setMp2Rss({ ...mp2rss, feedKey: event.target.value })} placeholder={mp2rss.hasFeedKey ? "留空则保持不变" : "Bearer Token / Feed Key"} /></label>
        </div>
        <div className="settings-actions">
          <small>Feed 密钥可在 <a href="https://mp2rss.bugcode.dev" target="_blank" rel="noreferrer">mp2rss.bugcode.dev</a> 控制台「账户设置」获取或重置，保存后再测试连接。</small>
          <button className="primary" disabled={busy === "mp2rss"}>{busy === "mp2rss" ? "保存中…" : "保存 Mp2RSS 配置"}</button>
        </div>
      </form>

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
