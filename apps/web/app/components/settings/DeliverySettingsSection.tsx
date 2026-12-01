"use client";

import type { FormEvent } from "react";
import type { DeliveryConfig } from "../../lib/types";
import { EyeIcon, EyeOffIcon } from "../ui/Icons";

export function DeliverySettingsSection({
  value,
  onChange,
  onSubmit,
  onReset,
  dirty,
  busy,
  showSmtpPassword,
  showWebhookToken,
  onToggleSmtpPassword,
  onToggleWebhookToken,
}: {
  value: DeliveryConfig;
  onChange: (next: DeliveryConfig) => void;
  onSubmit: (event: FormEvent) => void;
  onReset: () => void;
  dirty: boolean;
  busy: string;
  showSmtpPassword: boolean;
  showWebhookToken: boolean;
  onToggleSmtpPassword: () => void;
  onToggleWebhookToken: () => void;
}) {
  const smtpConfigured = Boolean(value.smtpHost.trim());
  const webhookConfigured = Boolean(value.webhookUrl.trim());

  return (
    <form className="card settings-panel" onSubmit={onSubmit}>
      <div className="card-head">
        <div>
          <h3>报告投递通道（SMTP &amp; Webhook）</h3>
          <p>为定时推送计划与报告手动投递/补发提供邮件和群机器人通道。</p>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-head">
          <div>
            <h4>邮件服务器（SMTP）</h4>
            <p>配置企业邮箱或自建 SMTP 发信服务，支持 TLS/SSL 安全传输。</p>
          </div>
          <span className={`badge ${smtpConfigured ? "badge-emerald" : "badge-neutral"}`}>
            {smtpConfigured && <i className="badge-dot" />}
            {smtpConfigured ? "已配置" : "未启用"}
          </span>
        </div>

        <div className="form-grid-2">
          <div>
            <label className="field-label" htmlFor="cfg-smtp-host">SMTP Host</label>
            <input
              id="cfg-smtp-host"
              className="input"
              value={value.smtpHost}
              onChange={(event) => onChange({ ...value, smtpHost: event.target.value })}
              placeholder="smtp.example.com"
            />
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-smtp-port">SMTP Port</label>
            <input
              id="cfg-smtp-port"
              className="input num"
              type="number"
              value={value.smtpPort}
              onChange={(event) => onChange({ ...value, smtpPort: Number(event.target.value) })}
            />
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-smtp-user">SMTP 用户名</label>
            <input
              id="cfg-smtp-user"
              className="input"
              value={value.smtpUser}
              onChange={(event) => onChange({ ...value, smtpUser: event.target.value })}
            />
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-smtp-pass">
              <span>SMTP 密码</span>
              {value.hasSmtpPassword && <span className="badge badge-emerald">已配置</span>}
            </label>
            <div className="input-with-btn">
              <input
                id="cfg-smtp-pass"
                className="input"
                type={showSmtpPassword ? "text" : "password"}
                value={value.smtpPassword}
                onChange={(event) => onChange({ ...value, smtpPassword: event.target.value })}
                placeholder={value.hasSmtpPassword ? "留空则保持不变" : "Password / 授权码"}
              />
              <button
                type="button"
                className="input-eye"
                aria-label="切换 SMTP 密码显示"
                onClick={onToggleSmtpPassword}
              >
                {showSmtpPassword ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-mail-from">发件人名称与邮箱</label>
            <input
              id="cfg-mail-from"
              className="input"
              value={value.mailFrom}
              onChange={(event) => onChange({ ...value, mailFrom: event.target.value })}
              placeholder="Market Brief <brief@example.com>"
            />
          </div>

          <div style={{ display: "flex", alignItems: "flex-end" }}>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={value.smtpSecure}
                onChange={(event) => onChange({ ...value, smtpSecure: event.target.checked })}
              />
              <span>启用 SMTP TLS / SSL 安全传输</span>
            </label>
          </div>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-head">
          <div>
            <h4>群机器人与 Webhook 推送</h4>
            <p>将结构化研报摘要推送至飞书、企业微信或内部 HTTP 接收端。</p>
          </div>
          <span className={`badge ${webhookConfigured ? "badge-emerald" : "badge-neutral"}`}>
            {webhookConfigured && <i className="badge-dot" />}
            {webhookConfigured ? "已配置" : "未启用"}
          </span>
        </div>

        <div className="form-grid-2">
          <div className="span-2">
            <label className="field-label" htmlFor="cfg-webhook-url">
              Webhook URL（飞书 / 企业微信 / 自定义 JSON 接收端）
            </label>
            <input
              id="cfg-webhook-url"
              className="input"
              value={value.webhookUrl}
              onChange={(event) => onChange({ ...value, webhookUrl: event.target.value })}
              placeholder="https://..."
            />
          </div>

          <div className="span-2">
            <label className="field-label" htmlFor="cfg-webhook-token">
              <span>Webhook Bearer Token（可选）</span>
              {value.hasWebhookBearerToken && <span className="badge badge-emerald">已配置</span>}
            </label>
            <div className="input-with-btn">
              <input
                id="cfg-webhook-token"
                className="input"
                type={showWebhookToken ? "text" : "password"}
                value={value.webhookBearerToken}
                onChange={(event) => onChange({ ...value, webhookBearerToken: event.target.value })}
                placeholder={value.hasWebhookBearerToken ? "留空则保持不变" : "可选鉴权令牌"}
              />
              <button
                type="button"
                className="input-eye"
                aria-label="切换 Webhook Token 显示"
                onClick={onToggleWebhookToken}
              >
                {showWebhookToken ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="card-foot">
        <small style={{ color: "var(--ink-3)", fontSize: 13 }}>
          具体邮件收件人与推送频率可在「报告中心 → 定时推送计划」中按需配置。
        </small>
        <div className="settings-foot-actions">
          {dirty && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(busy)} onClick={onReset}>
              还原修改
            </button>
          )}
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "delivery"}>
            {busy === "delivery" ? "保存中…" : "保存投递配置"}
          </button>
        </div>
      </div>
    </form>
  );
}
