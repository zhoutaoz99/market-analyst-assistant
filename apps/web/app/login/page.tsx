"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "../lib/api";
import type { AuthMeResponse, AuthPublicStatus } from "../lib/types";
import { EyeIcon, EyeOffIcon, ShieldIcon } from "../components/ui/Icons";
import { useToast } from "../components/ui/ToastProvider";

function safeClientReturnTo(raw: string | null): string {
  if (!raw) return "/dashboard";
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("://") ||
    trimmed.includes("\\") ||
    trimmed.startsWith("/login") ||
    trimmed.startsWith("/auth/") ||
    trimmed.startsWith("/logout/")
  ) {
    return "/dashboard";
  }
  return trimmed;
}

export default function LoginPage() {
  const router = useRouter();
  const { toast } = useToast();

  const [status, setStatus] = useState<AuthPublicStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState("");
  const [loggedOutNotice, setLoggedOutNotice] = useState(false);
  const [returnTo, setReturnTo] = useState("/dashboard");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  // Local login form
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");

  // First-run admin setup form
  const [setupForm, setSetupForm] = useState({
    username: "admin",
    displayName: "系统管理员",
    employeeNo: "",
    email: "",
    password: "",
    confirmPassword: "",
  });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const err = params.get("auth_error") ?? "";
    const loggedOut = params.get("logged_out") === "1";
    const forceLocalParam = params.get("local") === "1";
    const nextReturnTo = safeClientReturnTo(params.get("return_to"));
    setAuthError(err);
    setLoggedOutNotice(loggedOut);
    setReturnTo(nextReturnTo);

    let cancelled = false;

    Promise.all([
      api<AuthPublicStatus>("/v1/auth/status"),
      api<AuthMeResponse>("/v1/auth/me").catch(() => null),
    ])
      .then(([publicStatus, me]) => {
        if (cancelled) return;
        if (me?.user) {
          router.replace(nextReturnTo);
          return;
        }
        setStatus(publicStatus);
        setLoading(false);

        if (
          publicStatus.initialized &&
          publicStatus.oidc.enabled &&
          publicStatus.oidc.autoRedirect &&
          !err &&
          !loggedOut &&
          !forceLocalParam
        ) {
          window.location.assign(`/auth/oidc/login?return_to=${encodeURIComponent(nextReturnTo)}`);
        }
      })
      .catch((error: Error) => {
        if (cancelled) return;
        setAuthError(error.message || "无法连接认证服务");
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [router]);

  async function handleLocalLogin(event: FormEvent) {
    event.preventDefault();
    setAuthError("");
    setBusy(true);
    try {
      await api("/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier: identifier.trim(), password }),
      });
      toast("登录成功");
      router.replace(returnTo);
    } catch (error) {
      setAuthError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSetupAdmin(event: FormEvent) {
    event.preventDefault();
    setAuthError("");
    if (setupForm.password.length < 8) {
      setAuthError("管理员密码至少需要 8 位字符");
      return;
    }
    if (setupForm.password !== setupForm.confirmPassword) {
      setAuthError("两次输入的密码不一致");
      return;
    }
    setBusy(true);
    try {
      await api("/v1/auth/setup", {
        method: "POST",
        body: JSON.stringify({
          username: setupForm.username.trim(),
          displayName: setupForm.displayName.trim(),
          employeeNo: setupForm.employeeNo.trim() || undefined,
          email: setupForm.email.trim() || undefined,
          password: setupForm.password,
        }),
      });
      toast("管理员账号初始化完成，欢迎使用");
      router.replace("/dashboard");
    } catch (error) {
      setAuthError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function startWecWorkSso() {
    setBusy(true);
    window.location.assign(`/auth/oidc/login?return_to=${encodeURIComponent(returnTo)}`);
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <img
            className="auth-brand-img"
            src="/wec-work-mark.svg"
            alt="Wec-Work"
            width={40}
            height={40}
          />
          <div>
            <h1>Wec-Work 市场情报分析台</h1>
            <p>
              {loading
                ? "正在检查系统认证状态…"
                : status && !status.initialized
                  ? "首次启动 · 创建系统管理员账号"
                  : "微信公众号研究与 AI 情报工作台"}
            </p>
          </div>
        </div>

        {loggedOutNotice && !authError && (
          <div className="inline-alert ok" style={{ marginBottom: 16 }}>
            <span>您已退出市场情报分析台。</span>
          </div>
        )}

        {authError && (
          <div className="inline-alert error" style={{ marginBottom: 16 }}>
            <span>{authError}</span>
          </div>
        )}

        {loading ? (
          <div className="auth-loading">
            <div className="skeleton-box" style={{ height: 52 }} />
            <div className="skeleton-box" style={{ height: 52 }} />
          </div>
        ) : status && !status.initialized ? (
          <form className="auth-form" onSubmit={(event) => void handleSetupAdmin(event)}>
            <div className="auth-notice">
              <ShieldIcon width={16} height={16} />
              <span>
                系统尚未初始化用户，请创建首个<strong>管理员</strong>账号。后续可在「系统配置」中对接
                wec-work 统一认证，并在「用户管理」中预置或授权其他成员。
              </span>
            </div>

            <div className="form-grid-2">
              <div>
                <label className="field-label" htmlFor="setup-username">管理员用户名</label>
                <input
                  id="setup-username"
                  className="input"
                  required
                  value={setupForm.username}
                  onChange={(e) => setSetupForm({ ...setupForm, username: e.target.value })}
                  placeholder="admin"
                  autoComplete="username"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="setup-name">显示姓名</label>
                <input
                  id="setup-name"
                  className="input"
                  required
                  value={setupForm.displayName}
                  onChange={(e) => setSetupForm({ ...setupForm, displayName: e.target.value })}
                  placeholder="系统管理员"
                />
              </div>
            </div>

            <div className="form-grid-2">
              <div>
                <label className="field-label" htmlFor="setup-emp">
                  <span>OA 工号（可选）</span>
                </label>
                <input
                  id="setup-emp"
                  className="input"
                  value={setupForm.employeeNo}
                  onChange={(e) => setSetupForm({ ...setupForm, employeeNo: e.target.value })}
                  placeholder="如 W00123"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="setup-email">邮箱（可选）</label>
                <input
                  id="setup-email"
                  className="input"
                  type="email"
                  value={setupForm.email}
                  onChange={(e) => setSetupForm({ ...setupForm, email: e.target.value })}
                  placeholder="admin@example.com"
                />
              </div>
            </div>

            <div>
              <label className="field-label" htmlFor="setup-password">登录密码（至少 8 位）</label>
              <div className="input-with-btn">
                <input
                  id="setup-password"
                  className="input"
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={8}
                  value={setupForm.password}
                  onChange={(e) => setSetupForm({ ...setupForm, password: e.target.value })}
                  placeholder="请输入强密码"
                  autoComplete="new-password"
                />
                <button
                  type="button"
                  className="input-eye"
                  aria-label="切换密码显示"
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>
            </div>

            <div>
              <label className="field-label" htmlFor="setup-confirm">确认密码</label>
              <input
                id="setup-confirm"
                className="input"
                type={showPassword ? "text" : "password"}
                required
                minLength={8}
                value={setupForm.confirmPassword}
                onChange={(e) => setSetupForm({ ...setupForm, confirmPassword: e.target.value })}
                placeholder="再次输入密码"
                autoComplete="new-password"
              />
            </div>

            <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
              {busy ? "正在初始化…" : "创建管理员并进入系统"}
            </button>
          </form>
        ) : (
          <div className="auth-form">
            {status?.oidc.enabled && (
              <>
                <button
                  type="button"
                  className="btn btn-primary auth-submit auth-sso-btn"
                  disabled={busy}
                  onClick={startWecWorkSso}
                >
                  <ShieldIcon width={16} height={16} />
                  <span>{status.oidc.buttonLabel || "使用 wec-work 统一认证登录"}</span>
                </button>
                <p className="auth-sso-hint">
                  通过 wec-work 身份中心（OIDC Authorization Code + PKCE S256）完成统一登录，按 OA 工号映射本平台账号。
                </p>
              </>
            )}

            {status?.oidc.enabled && status.localLoginEnabled && (
              <div className="auth-divider">
                <span>或使用本地账号登录</span>
              </div>
            )}

            {status?.localLoginEnabled ? (
              <form className="auth-form" onSubmit={(event) => void handleLocalLogin(event)}>
                <div>
                  <label className="field-label" htmlFor="login-id">用户名 / OA 工号</label>
                  <input
                    id="login-id"
                    className="input"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="输入用户名或 OA 工号（如 W00123）"
                    autoComplete="username"
                    autoFocus={!status.oidc.enabled}
                  />
                </div>

                <div>
                  <label className="field-label" htmlFor="login-password">密码</label>
                  <div className="input-with-btn">
                    <input
                      id="login-password"
                      className="input"
                      type={showPassword ? "text" : "password"}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="请输入本地登录密码"
                      autoComplete="current-password"
                    />
                    <button
                      type="button"
                      className="input-eye"
                      aria-label="切换密码显示"
                      onClick={() => setShowPassword((v) => !v)}
                    >
                      {showPassword ? <EyeOffIcon /> : <EyeIcon />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  className={`btn ${status.oidc.enabled ? "btn-secondary" : "btn-primary"} auth-submit`}
                  disabled={busy}
                >
                  {busy ? "登录中…" : "本地账号登录"}
                </button>
              </form>
            ) : (
              !status?.oidc.enabled && (
                <div className="inline-alert warn">
                  <span>当前未启用任何可用登录方式，请联系运维检查服务端配置。</span>
                </div>
              )
            )}
          </div>
        )}

        <div className="auth-foot">
          <span>私有化部署 · 受角色权限保护</span>
          <span>核心系统配置仅管理员可修改</span>
        </div>
      </div>
    </div>
  );
}
