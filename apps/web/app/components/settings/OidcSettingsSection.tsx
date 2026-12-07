"use client";

import type { FormEvent } from "react";
import type { OidcConfig } from "../../lib/types";
import { AlertIcon, CopyIcon, EyeIcon, EyeOffIcon } from "../ui/Icons";
import type { TestResultState } from "./types";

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

export function OidcSettingsSection({
  value,
  adminEmpInput,
  siteOrigin,
  onChange,
  onChangeAdminEmpInput,
  onCopy,
  onSubmit,
  onReset,
  onTest,
  dirty,
  busy,
  showSecret,
  onToggleSecret,
  testResult,
}: {
  value: OidcConfig;
  adminEmpInput: string;
  siteOrigin: string;
  onChange: (next: OidcConfig) => void;
  onChangeAdminEmpInput: (next: string) => void;
  onCopy: (text: string, label: string) => void;
  onSubmit: (event: FormEvent) => void;
  onReset: () => void;
  onTest: () => void;
  dirty: boolean;
  busy: string;
  showSecret: boolean;
  onToggleSecret: () => void;
  testResult?: TestResultState;
}) {
  const defaultCallbackUri = siteOrigin ? `${siteOrigin}/auth/callback` : "https://app.example.com/auth/callback";
  const defaultLogoutUri = siteOrigin ? `${siteOrigin}/logout/done` : "https://app.example.com/logout/done";
  const hasHttpWarning =
    isNonLocalhostHttp(value.issuer) ||
    isNonLocalhostHttp(value.redirectUri) ||
    isNonLocalhostHttp(value.postLogoutRedirectUri);

  return (
    <form className="card settings-panel" onSubmit={onSubmit}>
      <div className="card-head">
        <div>
          <h3>wec-work 统一认证（OIDC / SSO）</h3>
          <p>
            标准 OIDC Authorization Code + PKCE S256，服务端兑换 Token 与 JWKS 验签，严格按 OA 工号（<code>employee_no</code>）唯一映射平台账号。
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={Boolean(busy)}
          onClick={onTest}
        >
          {busy === "test-oidc" ? "检测中…" : "测试 Discovery & JWKS"}
        </button>
      </div>

      {/* 总开关与告警 */}
      <div className="settings-toggle-strip">
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={value.enabled}
            onChange={(event) => onChange({ ...value, enabled: event.target.checked })}
          />
          <strong>启用 wec-work 统一认证登录</strong>
        </label>
        <span className="badge badge-indigo">PKCE S256 · RS256 · JWKS 自动刷新</span>
      </div>

      {(testResult || hasHttpWarning) && (
        <div className="settings-alerts-bar">
          {testResult && (
            <div
              className={`inline-alert ${testResult.ok ? "ok" : "error"}`}
              style={{ flexDirection: "column", alignItems: "flex-start" }}
            >
              <span>
                {testResult.message}
                {testResult.latencyMs ? `（响应耗时 ${testResult.latencyMs}ms）` : ""}
              </span>
              {testResult.warnings && testResult.warnings.length > 0 && (
                <small style={{ color: "var(--amber)", marginTop: 4 }}>
                  提醒：{testResult.warnings.join("；")}
                </small>
              )}
            </div>
          )}

          {hasHttpWarning && (
            <div className="inline-alert warn">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <AlertIcon width={15} height={15} />
                检测到非 localhost 的 HTTP 地址：生产环境接入 wec-work 统一认证请务必使用 HTTPS。
              </span>
            </div>
          )}
        </div>
      )}

      {/* 子块 1：应用凭据与服务端点 */}
      <div className="settings-section">
        <div className="settings-section-head">
          <div>
            <h4>应用凭据与服务端点</h4>
            <p>填写 wec-work 身份中心颁发的 Issuer、Client ID 及服务端认证凭据。</p>
          </div>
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
              value={value.issuer}
              onChange={(event) => onChange({ ...value, issuer: event.target.value })}
              placeholder="https://work.example.com/idp"
            />
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-oidc-client-id">Client ID</label>
            <input
              id="cfg-oidc-client-id"
              className="input"
              value={value.clientId}
              onChange={(event) => onChange({ ...value, clientId: event.target.value })}
              placeholder="app_7f3c9a1b2d4e5f60"
            />
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-oidc-client-type">客户端类型</label>
            <select
              id="cfg-oidc-client-type"
              className="select"
              value={value.isPublic ? "public" : "confidential"}
              onChange={(event) => {
                const isPublic = event.target.value === "public";
                onChange({
                  ...value,
                  isPublic,
                  tokenEndpointAuthMethod: isPublic
                    ? "none"
                    : value.tokenEndpointAuthMethod === "none"
                      ? "client_secret_basic"
                      : value.tokenEndpointAuthMethod,
                });
              }}
            >
              <option value="confidential">Confidential Client（服务端 Client Secret + PKCE S256）</option>
              <option value="public">Public Client（无 Secret，强制 PKCE S256）</option>
            </select>
          </div>

          {!value.isPublic && (
            <>
              <div>
                <label className="field-label" htmlFor="cfg-oidc-secret">
                  <span>Client Secret</span>
                  {value.hasClientSecret && <span className="badge badge-emerald">已配置</span>}
                </label>
                <div className="input-with-btn">
                  <input
                    id="cfg-oidc-secret"
                    className="input"
                    type={showSecret ? "text" : "password"}
                    value={value.clientSecret}
                    onChange={(event) => onChange({ ...value, clientSecret: event.target.value })}
                    placeholder={value.hasClientSecret ? "留空则保持当前加密 Secret 不变" : "wec-work 创建 Client 时的一次性 Secret"}
                  />
                  <button
                    type="button"
                    className="input-eye"
                    aria-label="切换 Client Secret 显示"
                    onClick={onToggleSecret}
                  >
                    {showSecret ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
              </div>

              <div>
                <label className="field-label" htmlFor="cfg-oidc-auth-method">Token 端点认证方式</label>
                <select
                  id="cfg-oidc-auth-method"
                  className="select"
                  value={value.tokenEndpointAuthMethod === "client_secret_post" ? "client_secret_post" : "client_secret_basic"}
                  onChange={(event) =>
                    onChange({
                      ...value,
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
        </div>
      </div>

      {/* 子块 2：回调地址与作用域 */}
      <div className="settings-section">
        <div className="settings-section-head">
          <div>
            <h4>回调地址与权限作用域</h4>
            <p>以下回调地址须在 wec-work 客户端白名单中精确注册，可直接一键复制提交给管理员。</p>
          </div>
        </div>

        <div className="form-grid-2">
          <div className="span-2">
            <label className="field-label" htmlFor="cfg-oidc-redirect">
              <span>回调地址（redirect_uri，需在 wec-work 精确注册）</span>
              <span className="inline-link-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => onChange({ ...value, redirectUri: defaultCallbackUri })}
                >
                  填入当前站点地址
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => onCopy(value.redirectUri || defaultCallbackUri, "回调地址")}
                >
                  <CopyIcon width={12} height={12} />
                  复制
                </button>
              </span>
            </label>
            <input
              id="cfg-oidc-redirect"
              className="input"
              value={value.redirectUri}
              onChange={(event) => onChange({ ...value, redirectUri: event.target.value })}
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
                  onClick={() => onChange({ ...value, postLogoutRedirectUri: defaultLogoutUri })}
                >
                  填入默认地址
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => onCopy(value.postLogoutRedirectUri || defaultLogoutUri, "登出回跳地址")}
                >
                  <CopyIcon width={12} height={12} />
                  复制
                </button>
              </span>
            </label>
            <input
              id="cfg-oidc-post-logout"
              className="input"
              value={value.postLogoutRedirectUri}
              onChange={(event) => onChange({ ...value, postLogoutRedirectUri: event.target.value })}
              placeholder={defaultLogoutUri}
            />
          </div>

          <div className="span-2">
            <label className="field-label" htmlFor="cfg-oidc-scopes">Scopes（空格分隔）</label>
            <input
              id="cfg-oidc-scopes"
              className="input"
              value={value.scopes}
              onChange={(event) => onChange({ ...value, scopes: event.target.value })}
              placeholder="openid profile email employee"
            />
            <small className="field-hint">至少包含 openid；按 OA 工号映射账号需包含 employee。</small>
          </div>
        </div>
      </div>

      {/* 子块 3：账号映射与登录策略 */}
      <div className="settings-section">
        <div className="settings-section-head">
          <div>
            <h4>账号映射、会话与登录策略</h4>
            <p>配置自动建号规则、初始管理员 OA 工号、本平台会话有效期及登录页回退行为。</p>
          </div>
        </div>

        <div className="form-grid-2">
          <div>
            <label className="field-label" htmlFor="cfg-oidc-ttl">本平台会话有效期（小时，推荐 ≤ 8）</label>
            <input
              id="cfg-oidc-ttl"
              className="input num"
              type="number"
              min={1}
              max={24}
              value={value.sessionTtlHours}
              onChange={(event) => onChange({ ...value, sessionTtlHours: Number(event.target.value) })}
            />
            <small className="field-hint">短 TTL 兜底离职/停用回收，不直接复用 wec-work Access Token。</small>
          </div>

          <div>
            <label className="field-label" htmlFor="cfg-oidc-btn-label">登录页 SSO 按钮文案</label>
            <input
              id="cfg-oidc-btn-label"
              className="input"
              value={value.buttonLabel}
              onChange={(event) => onChange({ ...value, buttonLabel: event.target.value })}
              placeholder="使用 wec-work 统一认证登录"
            />
          </div>

          <div className="span-2">
            <label className="field-label" htmlFor="cfg-oidc-admin-emps">管理员 OA 工号列表（逗号分隔）</label>
            <input
              id="cfg-oidc-admin-emps"
              className="input"
              value={adminEmpInput}
              onChange={(event) => onChangeAdminEmpInput(event.target.value)}
              placeholder="如 W00001, W00002"
            />
            <small className="field-hint">wec-work 内置唯一系统管理员 admin（经身份中心签发 account_type=system_admin）免工号直接映射为本平台系统管理员；其他无 OA 工号的 wec-work 本地管理员（account_type=local_admin）同样免工号按 oidc_sub 独立建号登录（默认普通成员，不与 admin 混用）；此处可额外配置其他 OA 工号在首次 JIT 登录时授予管理员角色，已有账号请在「用户与权限」调整。</small>
          </div>

          <div className="span-2 oidc-checks-grid">
            <label className="check-card">
              <input
                type="checkbox"
                checked={value.allowJit}
                onChange={(event) => onChange({ ...value, allowJit: event.target.checked })}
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
                checked={value.requireEmployeeNo}
                onChange={(event) => onChange({ ...value, requireEmployeeNo: event.target.checked })}
              />
              <span>
                <strong>强制要求 OA 工号（employee_no）</strong>
                <small style={{ display: "block", color: "var(--ink-3)", fontSize: 12 }}>
                  推荐开启：没有 OA 工号的普通账号拒绝登录（内置系统管理员与 wec-work 本地管理员除外），避免身份漂移
                </small>
              </span>
            </label>

            <label className="check-card">
              <input
                type="checkbox"
                checked={value.localLoginEnabled}
                onChange={(event) => onChange({ ...value, localLoginEnabled: event.target.checked })}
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
                checked={value.autoRedirect}
                onChange={(event) => onChange({ ...value, autoRedirect: event.target.checked })}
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
        <div className="settings-foot-actions">
          {dirty && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(busy)} onClick={onReset}>
              还原修改
            </button>
          )}
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "oidc"}>
            {busy === "oidc" ? "保存中…" : "保存统一认证配置"}
          </button>
        </div>
      </div>
    </form>
  );
}
