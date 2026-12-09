"use client";

import { formatPollIntervalPhrase } from "../../lib/markdown";
import type { ViewName } from "../../lib/types";
import type { ShellHealthSummary } from "./AppContext";

export function SystemHealthPopover({
  health,
  isAdmin,
  canConfigureSettings,
  onNavigate,
  onRefresh,
  onClose,
}: {
  health: ShellHealthSummary;
  isAdmin: boolean;
  canConfigureSettings?: boolean;
  onNavigate: (view: ViewName) => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const mp2rssStatus = !health.mp2rssConfigured
    ? { label: "未配置", tone: "amber" }
    : health.providerAlerts > 0
      ? { label: `${health.providerAlerts} 项异常`, tone: "amber" }
      : { label: "正常", tone: "emerald" };

  const llmStatus = health.llmConfigured
    ? { label: "已配置", tone: "emerald" }
    : { label: "未配置", tone: "amber" };

  const deliveryStatus = health.deliveryConfigured
    ? { label: "已配置", tone: "emerald" }
    : { label: "未启用", tone: "neutral" };

  const oidcStatus = health.oidcEnabled
    ? { label: "已启用", tone: "emerald" }
    : { label: "未启用", tone: "neutral" };

  return (
    <div className="health-popover" role="dialog" aria-label="系统连通状态">
      <div className="health-popover-head">
        <h4>系统运行与配置状态</h4>
        <button type="button" className="btn btn-ghost btn-xs" onClick={onRefresh}>
          刷新状态
        </button>
      </div>

      <div className="health-row">
        <div>
          <strong>Mp2RSS 数据源</strong>
          <small>
            {health.mp2rssConfigured
              ? `${health.sourceCount} 个公众号 · ${formatPollIntervalPhrase(health.mp2rssPollIntervalSec)}同步 · ${health.providerAlerts ? `${health.providerAlerts} 个异常/限流` : "全部正常"}`
              : isAdmin
                ? "请先配置 Feed 密钥"
                : "待管理员配置 Feed 密钥"}
          </small>
        </div>
        <span className={`badge badge-${mp2rssStatus.tone}`}>{mp2rssStatus.label}</span>
      </div>

      <div className="health-row">
        <div>
          <strong>大语言模型 (LLM)</strong>
          <small>
            {health.llmConfigured
              ? "AI 摘要与研报分析服务已就绪"
              : isAdmin
                ? "未配置 API Key"
                : "待管理员配置模型"}
          </small>
        </div>
        <span className={`badge badge-${llmStatus.tone}`}>{llmStatus.label}</span>
      </div>

      <div className="health-row">
        <div>
          <strong>报告投递通道</strong>
          <small>
            {health.deliveryConfigured
              ? health.microsoftMailConfigured && health.microsoftMailEmail
                ? `微软邮件（${health.microsoftMailEmail}）/ 企业微信 / Webhook`
                : "企业微信 / 微软邮件 / Webhook 已配置"
              : "按需在系统配置启用"}
          </small>
        </div>
        <span className={`badge badge-${deliveryStatus.tone}`}>{deliveryStatus.label}</span>
      </div>

      <div className="health-row">
        <div>
          <strong>wec-work 统一认证</strong>
          <small>{health.oidcEnabled ? "已接入 OIDC 身份中心" : "仅使用本地账号登录"}</small>
        </div>
        <span className={`badge badge-${oidcStatus.tone}`}>{oidcStatus.label}</span>
      </div>

      <div className="health-popover-foot">
        {health.providerAlerts > 0 ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              onClose();
              onNavigate("sources");
            }}
          >
            处理异常来源
          </button>
        ) : (
          <span style={{ fontSize: 12, color: "var(--ink-3)", alignSelf: "center" }}>
            {isAdmin ? "本地 PostgreSQL 正常" : "核心配置仅管理员可修改"}
          </span>
        )}
        {(canConfigureSettings ?? isAdmin) && (
          <button
            type="button"
            className="btn btn-soft btn-sm"
            onClick={() => {
              onClose();
              onNavigate("settings");
            }}
          >
            {isAdmin ? "系统配置 →" : "投递配置 →"}
          </button>
        )}
      </div>
    </div>
  );
}
