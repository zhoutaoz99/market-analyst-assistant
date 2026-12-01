"use client";

import type { FormEvent } from "react";
import {
  DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
  formatPollIntervalPhrase,
  MP2RSS_POLL_INTERVAL_OPTIONS,
} from "../../lib/markdown";
import type { Mp2RssConfig } from "../../lib/types";
import { EyeIcon, EyeOffIcon } from "../ui/Icons";
import type { TestResultState } from "./types";

export function Mp2RssSettingsSection({
  value,
  onChange,
  onSubmit,
  onReset,
  onTest,
  dirty,
  busy,
  showSecret,
  onToggleSecret,
  testResult,
}: {
  value: Mp2RssConfig;
  onChange: (next: Mp2RssConfig) => void;
  onSubmit: (event: FormEvent) => void;
  onReset: () => void;
  onTest: () => void;
  dirty: boolean;
  busy: string;
  showSecret: boolean;
  onToggleSecret: () => void;
  testResult?: TestResultState;
}) {
  const pollIntervalSec = value.pollIntervalSec || DEFAULT_MP2RSS_POLL_INTERVAL_SEC;
  const hasCustomInterval = !MP2RSS_POLL_INTERVAL_OPTIONS.some((opt) => opt.value === pollIntervalSec);

  return (
    <form className="card settings-panel" onSubmit={onSubmit}>
      <div className="card-head">
        <div>
          <h3>Mp2RSS 公众号数据源</h3>
          <p>用于管理整号订阅、增量拉取结构化 Markdown 正文与历史回补。</p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={Boolean(busy)}
          onClick={onTest}
        >
          {busy === "test-mp2rss" ? "测试中…" : "测试连接"}
        </button>
      </div>

      <div className="settings-section">
        <div className="settings-section-head">
          <div>
            <h4>接口端点与鉴权密钥</h4>
            <p>配置 Mp2RSS 服务地址与账户 Feed Key，用于同步订阅列表和抓取文章正文。</p>
          </div>
        </div>

        {testResult && (
          <div className={`inline-alert ${testResult.ok ? "ok" : "error"}`} style={{ marginBottom: 14 }}>
            <span>
              {testResult.message}
              {testResult.latencyMs ? `（响应耗时 ${testResult.latencyMs}ms）` : ""}
            </span>
          </div>
        )}

        <div className="form-grid-2">
          <div>
            <label className="field-label" htmlFor="cfg-mp2rss-url">API Base URL</label>
            <input
              id="cfg-mp2rss-url"
              className="input"
              value={value.baseUrl}
              onChange={(event) => onChange({ ...value, baseUrl: event.target.value })}
              placeholder="https://mp2rss.bugcode.dev"
            />
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-mp2rss-key">
              <span>Feed 密钥</span>
              {value.hasFeedKey && <span className="badge badge-emerald">已配置</span>}
            </label>
            <div className="input-with-btn">
              <input
                id="cfg-mp2rss-key"
                className="input"
                type={showSecret ? "text" : "password"}
                value={value.feedKey}
                onChange={(event) => onChange({ ...value, feedKey: event.target.value })}
                placeholder={value.hasFeedKey ? "留空则保持当前加密密钥不变" : "Bearer Token / Feed Key"}
              />
              <button
                type="button"
                className="input-eye"
                aria-label="切换密钥显示"
                onClick={onToggleSecret}
              >
                {showSecret ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-head">
          <div>
            <h4>自动同步调度</h4>
            <p>所有已启用的公众号订阅统一按此频率检查更新，保存后立即对全部订阅生效。</p>
          </div>
        </div>

        <div className="form-grid-2">
          <div>
            <label className="field-label" htmlFor="cfg-mp2rss-interval">全局同步频率</label>
            <select
              id="cfg-mp2rss-interval"
              className="select"
              value={pollIntervalSec}
              onChange={(event) => onChange({ ...value, pollIntervalSec: Number(event.target.value) })}
            >
              {hasCustomInterval && (
                <option value={pollIntervalSec}>{formatPollIntervalPhrase(pollIntervalSec)}</option>
              )}
              {MP2RSS_POLL_INTERVAL_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <small className="field-hint">
              系统会在基准频率上附加小幅随机抖动以分散请求压力；单个公众号仍可在订阅列表中手动立即同步。
            </small>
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
        <div className="settings-foot-actions">
          {dirty && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(busy)} onClick={onReset}>
              还原修改
            </button>
          )}
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "mp2rss"}>
            {busy === "mp2rss" ? "保存中…" : "保存 Mp2RSS 配置"}
          </button>
        </div>
      </div>
    </form>
  );
}
