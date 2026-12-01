"use client";

import type { FormEvent } from "react";
import type { LlmConfig } from "../../lib/types";
import { EyeIcon, EyeOffIcon } from "../ui/Icons";
import type { TestResultState } from "./types";

const LLM_PRESETS = [
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-reasoner" },
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-5-mini" },
  { label: "通义千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
];

export function LlmSettingsSection({
  value,
  onChange,
  onApplyPreset,
  onSubmit,
  onReset,
  onTest,
  dirty,
  busy,
  showSecret,
  onToggleSecret,
  testResult,
}: {
  value: LlmConfig;
  onChange: (next: LlmConfig) => void;
  onApplyPreset: (preset: { label: string; baseUrl: string; model: string }) => void;
  onSubmit: (event: FormEvent) => void;
  onReset: () => void;
  onTest: () => void;
  dirty: boolean;
  busy: string;
  showSecret: boolean;
  onToggleSecret: () => void;
  testResult?: TestResultState;
}) {
  return (
    <form className="card settings-panel" onSubmit={onSubmit}>
      <div className="card-head">
        <div>
          <h3>大语言模型（OpenAI-Compatible）</h3>
          <p>驱动文章自动 AI 摘要、智能报告助手多轮分析与定时研报生成。</p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={Boolean(busy)}
          onClick={onTest}
        >
          {busy === "test-llm" ? "测试中…" : "测试连接"}
        </button>
      </div>

      <div className="settings-section">
        <div className="settings-section-head">
          <div>
            <h4>模型服务接入与密钥</h4>
            <p>支持 OpenAI、DeepSeek、通义千问及任意兼容 OpenAI Chat Completions 协议的私有网关。</p>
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

        <div className="preset-row">
          <span style={{ fontSize: 13, color: "var(--ink-3)", fontWeight: 600 }}>快捷预设：</span>
          {LLM_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className={`filter-pill ${value.baseUrl === preset.baseUrl ? "active" : ""}`}
              onClick={() => onApplyPreset(preset)}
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
              value={value.baseUrl}
              onChange={(event) => onChange({ ...value, baseUrl: event.target.value })}
              placeholder="https://api.openai.com/v1"
            />
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-llm-model">模型名称</label>
            <input
              id="cfg-llm-model"
              className="input"
              value={value.model}
              onChange={(event) => onChange({ ...value, model: event.target.value })}
              placeholder="gpt-5-mini / deepseek-reasoner"
            />
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-llm-key">
              <span>API Key</span>
              {value.hasApiKey && <span className="badge badge-emerald">已配置</span>}
            </label>
            <div className="input-with-btn">
              <input
                id="cfg-llm-key"
                className="input"
                type={showSecret ? "text" : "password"}
                value={value.apiKey}
                onChange={(event) => onChange({ ...value, apiKey: event.target.value })}
                placeholder={value.hasApiKey ? "留空则保持当前加密密钥不变" : "sk-..."}
              />
              <button
                type="button"
                className="input-eye"
                aria-label="切换 API Key 显示"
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
            <h4>生成与上下文参数</h4>
            <p>控制研报生成的严谨程度与单次推理可引用的最大文章数量。</p>
          </div>
        </div>

        <div className="form-grid-2">
          <div>
            <label className="field-label" htmlFor="cfg-llm-temp">Temperature（推荐 0.2 保持研报严谨）</label>
            <input
              id="cfg-llm-temp"
              className="input num"
              type="number"
              step="0.1"
              min={0}
              max={2}
              value={value.temperature}
              onChange={(event) => onChange({ ...value, temperature: Number(event.target.value) })}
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
              value={value.maxDocuments}
              onChange={(event) => onChange({ ...value, maxDocuments: Number(event.target.value) })}
            />
          </div>
        </div>
      </div>

      <div className="card-foot">
        <small style={{ color: "var(--ink-3)", fontSize: 13 }}>
          保存后建议点击右上角「测试连接」验证模型响应可用性。
        </small>
        <div className="settings-foot-actions">
          {dirty && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(busy)} onClick={onReset}>
              还原修改
            </button>
          )}
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "llm"}>
            {busy === "llm" ? "保存中…" : "保存模型配置"}
          </button>
        </div>
      </div>
    </form>
  );
}
