"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import type { MicrosoftMailCloud, MicrosoftMailConfig } from "../../lib/types";
import { useAppShell } from "../layout/AppContext";
import { useConfirm } from "../ui/ConfirmDialog";
import { AlertIcon, CopyIcon, EyeIcon, EyeOffIcon, MailIcon } from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";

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

function formatDateTime(iso: string | undefined): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}

export function MicrosoftMailSettingsSection({
  value,
  savedValue,
  siteOrigin,
  callbackBanner,
  onDismissCallbackBanner,
  onChange,
  onSyncSaved,
  onCopy,
  onReset,
  dirty,
  busy,
  showSecret,
  onToggleSecret,
}: {
  value: MicrosoftMailConfig;
  savedValue: MicrosoftMailConfig;
  siteOrigin: string;
  callbackBanner: { ok: boolean; message: string } | null;
  onDismissCallbackBanner: () => void;
  onChange: (next: MicrosoftMailConfig) => void;
  onSyncSaved: (next: MicrosoftMailConfig) => void;
  onCopy: (text: string, label: string) => void;
  onReset: () => void;
  dirty: boolean;
  busy: string;
  showSecret: boolean;
  onToggleSecret: () => void;
}) {
  const { user } = useAppShell();
  const { toast } = useToast();
  const { confirm } = useConfirm();

  const savedConfigured = Boolean(
    savedValue.tenantId.trim() && savedValue.clientId.trim() && savedValue.hasClientSecret,
  );
  const formConfigured = Boolean(
    value.tenantId.trim() &&
      value.clientId.trim() &&
      (value.hasClientSecret || value.clientSecret.trim()),
  );
  const connected = Boolean(savedValue.connected && savedValue.connectedEmail);
  const secretExpired = Boolean(savedValue.secretExpired);

  const [showCredentials, setShowCredentials] = useState(!savedConfigured || secretExpired);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [actionBusy, setActionBusy] = useState<
    "" | "save" | "connect" | "toggle" | "disconnect" | "test"
  >("");
  const [testRecipient, setTestRecipient] = useState("");
  const [testFeedback, setTestFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    setTestRecipient((curr) => curr || user.email || savedValue.connectedEmail || "");
  }, [user.email, savedValue.connectedEmail]);

  // Auto-collapse credentials after initial load finds already-configured credentials (unless secret expired).
  useEffect(() => {
    if (savedConfigured && !secretExpired && !dirty) {
      setShowCredentials(false);
    } else if (!savedConfigured || secretExpired) {
      setShowCredentials(true);
    }
  }, [savedConfigured, secretExpired, dirty]);

  const autoCallbackUri = siteOrigin
    ? `${siteOrigin}/auth/microsoft-mail/callback`
    : "https://app.example.com/auth/microsoft-mail/callback";
  const effectiveCallbackUri = value.redirectUri.trim() || autoCallbackUri;
  const hasHttpWarning = isNonLocalhostHttp(effectiveCallbackUri);

  async function persistSettings(override?: Partial<MicrosoftMailConfig>): Promise<MicrosoftMailConfig> {
    const merged = { ...value, ...override };
    const next = await api<MicrosoftMailConfig>("/v1/settings/microsoft-mail", {
      method: "PUT",
      body: JSON.stringify({
        enabled: merged.enabled,
        cloud: merged.cloud,
        tenantId: merged.tenantId,
        clientId: merged.clientId,
        clientSecret: merged.clientSecret || undefined,
        secretExpiresOn: merged.secretExpiresOn,
        redirectUri: merged.redirectUri,
        expectedSenderEmail: merged.expectedSenderEmail,
        saveToSentItems: merged.saveToSentItems,
      }),
    });
    onSyncSaved(next);
    return next;
  }

  async function handleSaveOnly(event: FormEvent) {
    event.preventDefault();
    setActionBusy("save");
    try {
      await persistSettings();
      toast("微软应用凭据已加密保存");
      setShowCredentials(false);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setActionBusy("");
    }
  }

  async function handleOneClickConnect() {
    setActionBusy("connect");
    setTestFeedback(null);
    try {
      if (dirty || !savedConfigured) {
        await persistSettings();
      }
      const res = await api<{ authorizeUrl: string }>("/v1/settings/microsoft-mail/connect", {
        method: "POST",
      });
      if (!res.authorizeUrl) {
        throw new Error("未获取到微软授权地址");
      }
      window.location.assign(res.authorizeUrl);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
      setActionBusy("");
    }
  }

  async function handleToggleEnabled() {
    setActionBusy("toggle");
    try {
      const nextEnabled = !savedValue.enabled;
      await persistSettings({ enabled: nextEnabled });
      toast(nextEnabled ? "已启用平台微软统一邮件通道" : "已停用平台微软统一邮件通道");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setActionBusy("");
    }
  }

  async function handleDisconnect() {
    const confirmed = await confirm({
      title: "解绑微软统一发件账号",
      description: `解绑后将清空 ${savedValue.connectedEmail || "当前发件账号"} 的 OAuth 令牌，全平台邮件研报推送将暂停；已保存的 Entra 应用凭据会保留。确定继续吗？`,
      confirmLabel: "确认解绑",
      danger: true,
    });
    if (!confirmed) return;

    setActionBusy("disconnect");
    setTestFeedback(null);
    try {
      const next = await api<MicrosoftMailConfig>("/v1/settings/microsoft-mail/connection", {
        method: "DELETE",
      });
      onSyncSaved(next);
      toast("已解绑微软统一发件账号");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setActionBusy("");
    }
  }

  async function handleSendTest() {
    setActionBusy("test");
    setTestFeedback(null);
    try {
      const res = await api<{ ok: boolean; sender: string; recipient: string; message: string }>(
        "/v1/settings/microsoft-mail/test",
        {
          method: "POST",
          body: JSON.stringify({ to: testRecipient.trim() || undefined }),
        },
      );
      setTestFeedback({ ok: true, message: res.message });
      toast(res.message);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setTestFeedback({ ok: false, message: msg });
      toast(msg, "error");
    } finally {
      setActionBusy("");
    }
  }

  const anyBusy = Boolean(actionBusy) || Boolean(busy);
  const statusBadge = savedValue.ready
    ? { cls: "badge-emerald", text: "已就绪", dot: true }
    : secretExpired
      ? { cls: "badge-crimson", text: "密钥到期", dot: false }
      : connected
        ? { cls: "badge-amber", text: "已停用", dot: true }
        : savedConfigured
          ? { cls: "badge-amber", text: "待连接", dot: false }
          : { cls: "badge-neutral", text: "未配置", dot: false };

  return (
    <div className="delivery-panel-stack">
      <section className={`card settings-panel`}>
        <div className="card-head">
          <div>
            <h3>微软统一发件邮箱（平台级）</h3>
            <p>
              通过 Microsoft Graph OAuth 授权一个公司统一发件账号，全平台所有工作空间的研报邮件自动通过该账号发送，无需各空间配置 SMTP。
            </p>
          </div>
          <span className={`badge ${statusBadge.cls}`}>
            {statusBadge.dot && <i className="badge-dot" />}
            {statusBadge.text}
          </span>
        </div>

        {(callbackBanner || secretExpired || savedValue.lastError || hasHttpWarning) && (
          <div className="settings-alerts-bar">
            {callbackBanner && (
              <div
                className={`inline-alert ${callbackBanner.ok ? "ok" : "error"}`}
                style={{ justifyContent: "space-between", gap: 12 }}
              >
                <span>{callbackBanner.message}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={onDismissCallbackBanner}
                >
                  关闭
                </button>
              </div>
            )}

            {secretExpired && (
              <div className="inline-alert error">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <AlertIcon width={15} height={15} />
                  Client Secret 已到截止日期（{savedValue.secretExpiresOn}），请展开下方凭据区域更新密钥。
                </span>
              </div>
            )}

            {savedValue.lastError && (
              <div className="inline-alert error">
                <span>
                  最近发信或续期异常（{formatDateTime(savedValue.lastErrorAt)}）：{savedValue.lastError}
                </span>
              </div>
            )}

            {hasHttpWarning && (
              <div className="inline-alert warn">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <AlertIcon width={15} height={15} />
                  检测到非 localhost 的 HTTP 回调地址：生产环境接入 Microsoft Entra ID 回调请使用 HTTPS。
                </span>
              </div>
            )}
          </div>
        )}

        {/* 主操作区：已保存凭据时直接呈现一键连接/已连接卡片 */}
        {savedConfigured && (
          <div className="settings-section">
            {connected ? (
              <>
                <div className="wecom-bound-card">
                  <div className="wecom-bound-meta">
                    <div className="wecom-bound-title">
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                        <MailIcon width={16} height={16} />
                        <strong>
                          {savedValue.connectedDisplayName
                            ? `${savedValue.connectedDisplayName}（${savedValue.connectedEmail}）`
                            : savedValue.connectedEmail}
                        </strong>
                      </span>
                      <span className={`badge ${savedValue.enabled ? "badge-emerald" : "badge-amber"}`}>
                        {savedValue.enabled ? "发信已启用" : "已暂停发信"}
                      </span>
                    </div>
                    <span className="wecom-bound-id">
                      绑定时间：{formatDateTime(savedValue.connectedAt)} · 最近续期：
                      {formatDateTime(savedValue.lastRefreshedAt)}
                    </span>
                  </div>
                  <div className="wecom-qr-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={anyBusy || secretExpired}
                      onClick={() => void handleOneClickConnect()}
                    >
                      {actionBusy === "connect" ? "跳转中…" : "重新连接"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={anyBusy}
                      onClick={() => void handleToggleEnabled()}
                    >
                      {actionBusy === "toggle"
                        ? "处理中…"
                        : savedValue.enabled
                          ? "停用"
                          : "启用"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={anyBusy}
                      onClick={() => void handleDisconnect()}
                    >
                      {actionBusy === "disconnect" ? "解绑中…" : "解绑"}
                    </button>
                  </div>
                </div>

                {/* 发送测试邮件 */}
                <div style={{ marginTop: 14 }}>
                  <label className="field-label" htmlFor="cfg-ms-test-to">
                    连通性测试
                  </label>
                  <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                    <input
                      id="cfg-ms-test-to"
                      className="input"
                      type="email"
                      style={{ flex: "1 1 200px", minWidth: 0 }}
                      value={testRecipient}
                      onChange={(event) => setTestRecipient(event.target.value)}
                      placeholder="输入测试收件邮箱，例如 you@company.com"
                    />
                    <button
                      type="button"
                      className="btn btn-soft btn-sm"
                      disabled={anyBusy || !savedValue.ready || !testRecipient.trim()}
                      onClick={() => void handleSendTest()}
                    >
                      {actionBusy === "test" ? "发送中…" : "发送测试邮件"}
                    </button>
                  </div>
                </div>

                {testFeedback && (
                  <div className={`wecom-status-banner ${testFeedback.ok ? "is-ok" : "is-error"}`}>
                    {testFeedback.message}
                  </div>
                )}
              </>
            ) : (
              <div className="wecom-bound-card">
                <div className="wecom-bound-meta">
                  <div className="wecom-bound-title">
                    <span>Entra 应用凭据已保存，待连接发件账号</span>
                  </div>
                  <span className="wecom-bound-id">
                    Tenant: {savedValue.tenantId} · 点击右侧按钮登录公司统一发件微软账号即可完成授权。
                  </span>
                </div>
                <div className="wecom-qr-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={anyBusy || secretExpired}
                    onClick={() => void handleOneClickConnect()}
                  >
                    {actionBusy === "connect" ? "正在跳转微软…" : "一键连接微软发件账号"}
                  </button>
                </div>
              </div>
            )}

            <div style={{ marginTop: 12, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <small style={{ color: "var(--ink-3)", fontSize: 12.5, wordBreak: "break-all" }}>
                Web 回调地址（{savedValue.redirectUri ? "手动配置" : "自动推导"}）：
                <code>{effectiveCallbackUri}</code>
              </small>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => onCopy(effectiveCallbackUri, "回调地址")}
                >
                  <CopyIcon width={12} height={12} />
                  复制回调地址
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => setShowCredentials((curr) => !curr)}
                >
                  {showCredentials ? "收起应用凭据" : "修改凭据与回调地址"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 凭据表单：首次配置直接显示仅 3 个核心字段；已配置后可折叠收纳 */}
        {showCredentials && (
          <form onSubmit={(event) => void handleSaveOnly(event)}>
            <div className="settings-section">
              <div className="settings-section-head">
                <div>
                  <h4>{savedConfigured ? "修改 Entra 应用凭据" : "填写 Microsoft Entra 应用凭据（仅 3 项）"}</h4>
                  <p>
                    在 Entra 门户注册 Web 应用，添加委托权限 <code>User.Read</code>、<code>Mail.Send</code>、
                    <code>offline_access</code>，并将下方回调地址登记到「身份验证 → Web」。
                  </p>
                </div>
              </div>

              <div className="form-grid-2">
                <div>
                  <label className="field-label" htmlFor="cfg-ms-tenant-id">
                    Tenant ID（租户 ID）
                  </label>
                  <input
                    id="cfg-ms-tenant-id"
                    className="input"
                    value={value.tenantId}
                    onChange={(event) => onChange({ ...value, tenantId: event.target.value })}
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  />
                </div>

                <div>
                  <label className="field-label" htmlFor="cfg-ms-client-id">
                    Client ID（应用 ID）
                  </label>
                  <input
                    id="cfg-ms-client-id"
                    className="input"
                    value={value.clientId}
                    onChange={(event) => onChange({ ...value, clientId: event.target.value })}
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  />
                </div>

                <div className="span-2">
                  <label className="field-label" htmlFor="cfg-ms-client-secret">
                    <span>Client Secret（密钥值）</span>
                    {value.hasClientSecret && <span className="badge badge-emerald">已配置</span>}
                  </label>
                  <div className="input-with-btn">
                    <input
                      id="cfg-ms-client-secret"
                      className="input"
                      type={showSecret ? "text" : "password"}
                      value={value.clientSecret}
                      onChange={(event) => onChange({ ...value, clientSecret: event.target.value })}
                      placeholder={
                        value.hasClientSecret ? "留空则保持当前加密密钥不变" : "粘贴 Entra 应用生成的客户端密钥值"
                      }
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

                <div className="span-2">
                  <label className="field-label" htmlFor="cfg-ms-redirect">
                    <span>Web 回调地址（留空自动推导，支持手动填写 HTTPS 地址）</span>
                    <span className="inline-link-actions">
                      {value.redirectUri.trim() ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => onChange({ ...value, redirectUri: "" })}
                        >
                          恢复自动推导
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => onChange({ ...value, redirectUri: autoCallbackUri })}
                        >
                          填入当前站点地址
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => onCopy(effectiveCallbackUri, "Web 回调地址")}
                      >
                        <CopyIcon width={12} height={12} />
                        复制
                      </button>
                    </span>
                  </label>
                  <input
                    id="cfg-ms-redirect"
                    className="input"
                    value={value.redirectUri}
                    onChange={(event) => onChange({ ...value, redirectUri: event.target.value })}
                    placeholder={`留空将自动使用：${autoCallbackUri}`}
                  />
                  <small className="field-hint">
                    微软 Entra 非 localhost 仅允许 HTTPS 回调；若当前通过 HTTP 访问但已配置 HTTPS 反代（如{" "}
                    <code>https://172.22.4.180:3043/auth/microsoft-mail/callback</code>），可直接在此手动填写并保存。
                  </small>
                </div>
              </div>

              {/* 可选高级选项（默认折叠） */}
              <div style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => setShowAdvanced((curr) => !curr)}
                >
                  {showAdvanced ? "收起高级选项 ▲" : "展开高级选项（云环境、密钥到期日、指定发件邮箱、留底设置） ▼"}
                </button>

                {showAdvanced && (
                  <div className="form-grid-2" style={{ marginTop: 12 }}>
                    <div>
                      <label className="field-label" htmlFor="cfg-ms-cloud">
                        微软云环境
                      </label>
                      <select
                        id="cfg-ms-cloud"
                        className="select"
                        value={value.cloud}
                        onChange={(event) =>
                          onChange({ ...value, cloud: event.target.value as MicrosoftMailCloud })
                        }
                      >
                        <option value="global">国际版 Microsoft 365（默认）</option>
                        <option value="china">中国区世纪互联 21Vianet</option>
                      </select>
                    </div>

                    <div>
                      <label className="field-label" htmlFor="cfg-ms-secret-expires">
                        Client Secret 到期日（可选，北京时间）
                      </label>
                      <input
                        id="cfg-ms-secret-expires"
                        className="input"
                        type="date"
                        value={value.secretExpiresOn}
                        onChange={(event) => onChange({ ...value, secretExpiresOn: event.target.value })}
                      />
                    </div>

                    <div className="span-2">
                      <label className="field-label" htmlFor="cfg-ms-expected-sender">
                        限定发件邮箱（可选校验）
                      </label>
                      <input
                        id="cfg-ms-expected-sender"
                        className="input"
                        type="email"
                        value={value.expectedSenderEmail}
                        onChange={(event) =>
                          onChange({ ...value, expectedSenderEmail: event.target.value })
                        }
                        placeholder="留空不限制，填写后回调将校验一致"
                      />
                    </div>

                    <div className="span-2">
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={value.saveToSentItems}
                          onChange={(event) =>
                            onChange({ ...value, saveToSentItems: event.target.checked })
                          }
                        />
                        <span>发送后保留副本到发件箱「已发送」文件夹（默认关闭以防占满配额）</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="card-foot">
              <small style={{ color: "var(--ink-3)", fontSize: 12.5 }}>
                {connected
                  ? "仅更新 Client Secret 无需重新授权；更换 Tenant ID 或 Client ID 将重置绑定。"
                  : "填写上方 3 项后，点击右侧按钮将自动保存并跳转微软授权页面。"}
              </small>
              <div className="settings-foot-actions">
                {dirty && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={anyBusy}
                    onClick={onReset}
                  >
                    还原
                  </button>
                )}
                {!connected ? (
                  <>
                    <button
                      type="submit"
                      className="btn btn-secondary btn-sm"
                      disabled={anyBusy || !formConfigured}
                    >
                      {actionBusy === "save" ? "保存中…" : "仅保存凭据"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={anyBusy || !formConfigured}
                      onClick={() => void handleOneClickConnect()}
                    >
                      {actionBusy === "connect" ? "正在跳转微软…" : "保存并一键连接微软账号"}
                    </button>
                  </>
                ) : (
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={anyBusy || !formConfigured}
                  >
                    {actionBusy === "save" ? "保存中…" : "保存修改"}
                  </button>
                )}
              </div>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
