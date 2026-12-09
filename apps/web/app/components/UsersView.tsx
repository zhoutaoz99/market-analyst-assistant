"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { api, formatDate } from "../lib/api";
import type { AuthAuditLogItem, AuthUser, UserRole } from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import { UserServiceTokensDrawer } from "./settings/UserServiceTokensDrawer";
import { UserSourcesDrawer } from "./sources/UserSourcesDrawer";
import { useConfirm } from "./ui/ConfirmDialog";
import { EditIcon, KeyIcon, LogoutIcon, PlusIcon, SearchIcon, ShieldIcon, TrashIcon } from "./ui/Icons";
import { Modal } from "./ui/Modal";
import { useToast } from "./ui/ToastProvider";

interface UsersResponse {
  items: AuthUser[];
  stats: {
    total: number;
    admins: number;
    withEmployeeNo: number;
    disabled: number;
  };
}

const AUDIT_LABELS: Record<string, { label: string; tone: string }> = {
  "setup.admin_created": { label: "初始化管理员", tone: "emerald" },
  "setup.admin_bootstrapped": { label: "环境初始化管理员", tone: "emerald" },
  "login.local.success": { label: "本地登录成功", tone: "emerald" },
  "login.local.failed": { label: "本地登录失败", tone: "crimson" },
  "login.oidc.start": { label: "发起 SSO 授权", tone: "indigo" },
  "login.oidc.success": { label: "SSO 登录成功", tone: "emerald" },
  "login.oidc.denied": { label: "SSO 登录被拒", tone: "amber" },
  "login.oidc.failed": { label: "SSO 登录异常", tone: "crimson" },
  "user.jit_created": { label: "SSO 自动建号 (JIT)", tone: "indigo" },
  "user.created": { label: "新增/预置用户", tone: "emerald" },
  "user.updated": { label: "更新用户信息", tone: "neutral" },
  "user.password_changed": { label: "用户改密", tone: "neutral" },
  "user.password_reset": { label: "管理员重置密码", tone: "amber" },
  "user.sessions_revoked": { label: "强制下线", tone: "amber" },
  "user.deleted": { label: "删除用户", tone: "crimson" },
  "logout.local": { label: "本地登出", tone: "neutral" },
  "logout.global": { label: "全局登出", tone: "purple" },
  "settings.oidc.updated": { label: "更新 OIDC 配置", tone: "indigo" },
  "service_token.created": { label: "签发 MCP 服务令牌", tone: "emerald" },
  "service_token.revealed": { label: "复制 MCP 服务令牌", tone: "indigo" },
  "service_token.revoked": { label: "删除/轮换 MCP 服务令牌", tone: "amber" },
};

export function UsersView() {
  const { user: currentUser, refreshAuth, navigate } = useAppShell();
  const { toast } = useToast();
  const { confirm } = useConfirm();

  const [tab, setTab] = useState<"users" | "audit">("users");
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [stats, setStats] = useState({ total: 0, admins: 0, withEmployeeNo: 0, disabled: 0 });
  const [auditLogs, setAuditLogs] = useState<AuthAuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");

  // Filters
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"" | UserRole>("");
  const [statusFilter, setStatusFilter] = useState<"" | "active" | "disabled">("");

  // Create / edit modal
  const [editorMode, setEditorMode] = useState<null | { mode: "create" } | { mode: "edit"; target: AuthUser }>(null);
  const [form, setForm] = useState({
    username: "",
    displayName: "",
    employeeNo: "",
    email: "",
    department: "",
    role: "user" as UserRole,
    password: "",
  });

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<AuthUser | null>(null);
  const [resetPwd, setResetPwd] = useState("");

  // MCP service tokens drawer & user sources drawer
  const [tokenDrawerUser, setTokenDrawerUser] = useState<AuthUser | null>(null);
  const [sourceDrawerUser, setSourceDrawerUser] = useState<AuthUser | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set("search", search.trim());
      if (roleFilter) params.set("role", roleFilter);
      if (statusFilter) params.set("status", statusFilter);
      const qs = params.toString();
      const data = await api<UsersResponse>(qs ? `/v1/users?${qs}` : "/v1/users");
      setUsers(data.items);
      setStats(data.stats);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [roleFilter, search, statusFilter, toast]);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{ items: AuthAuditLogItem[] }>("/v1/auth/audit-logs?limit=100");
      setAuditLogs(data.items);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (tab === "users") {
      const timer = window.setTimeout(() => void loadUsers(), search ? 180 : 0);
      return () => window.clearTimeout(timer);
    }
    void loadAudit();
  }, [loadAudit, loadUsers, search, tab]);

  function openCreateModal() {
    setForm({
      username: "",
      displayName: "",
      employeeNo: "",
      email: "",
      department: "",
      role: "user",
      password: "",
    });
    setEditorMode({ mode: "create" });
  }

  function openEditModal(target: AuthUser) {
    setForm({
      username: target.username,
      displayName: target.displayName,
      employeeNo: target.employeeNo ?? "",
      email: target.email ?? "",
      department: target.department ?? "",
      role: target.role,
      password: "",
    });
    setEditorMode({ mode: "edit", target });
  }

  async function submitEditor(event: FormEvent) {
    event.preventDefault();
    if (!editorMode) return;
    setBusy("save-user");
    try {
      if (editorMode.mode === "create") {
        await api("/v1/users", {
          method: "POST",
          body: JSON.stringify({
            username: form.username.trim(),
            displayName: form.displayName.trim(),
            employeeNo: form.employeeNo.trim() || undefined,
            email: form.email.trim() || undefined,
            department: form.department.trim() || undefined,
            role: form.role,
            password: form.password.trim() || undefined,
          }),
        });
        toast("用户创建成功");
      } else {
        await api(`/v1/users/${editorMode.target.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            displayName: form.displayName.trim(),
            employeeNo: form.employeeNo.trim(),
            email: form.email.trim(),
            department: form.department.trim(),
            role: form.role,
          }),
        });
        toast("用户信息已更新");
        if (editorMode.target.id === currentUser.id) {
          await refreshAuth();
        }
      }
      setEditorMode(null);
      await loadUsers();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function toggleDisabled(target: AuthUser) {
    const nextDisabled = !target.disabled;
    const ok = await confirm({
      title: nextDisabled ? `停用账号「${target.displayName}」` : `重新启用账号「${target.displayName}」`,
      description: nextDisabled
        ? "停用后该用户将立即被强制下线，且无法再通过本地密码或 wec-work 统一认证登录。"
        : "启用后该用户可恢复正常登录。",
      confirmLabel: nextDisabled ? "确认停用" : "确认启用",
      danger: nextDisabled,
    });
    if (!ok) return;

    setBusy(`toggle-${target.id}`);
    try {
      await api(`/v1/users/${target.id}`, {
        method: "PATCH",
        body: JSON.stringify({ disabled: nextDisabled }),
      });
      toast(nextDisabled ? "账号已停用并吊销全部会话" : "账号已重新启用");
      await loadUsers();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function submitResetPassword(event: FormEvent) {
    event.preventDefault();
    if (!resetTarget) return;
    setBusy("reset-pwd");
    try {
      await api(`/v1/users/${resetTarget.id}/reset-password`, {
        method: "POST",
        body: JSON.stringify({ password: resetPwd }),
      });
      toast(`已重置「${resetTarget.displayName}」的本地密码并吊销其旧会话`);
      setResetTarget(null);
      setResetPwd("");
      await loadUsers();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function revokeSessions(target: AuthUser) {
    const ok = await confirm({
      title: `强制「${target.displayName}」下线`,
      description: "将吊销该用户在本平台的所有活跃会话（不影响其 wec-work 统一会话）。",
      confirmLabel: "确认强制下线",
      danger: true,
    });
    if (!ok) return;
    setBusy(`revoke-${target.id}`);
    try {
      const res = await api<{ revokedSessions: number }>(`/v1/users/${target.id}/revoke-sessions`, {
        method: "POST",
      });
      toast(`已吊销 ${res.revokedSessions} 个活跃会话`);
      await loadUsers();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function deleteUser(target: AuthUser) {
    const ok = await confirm({
      title: `删除账号「${target.displayName}」`,
      description: "删除操作不可恢复。若员工离职，通常建议先「停用」以保留审计关联。确认要永久删除吗？",
      confirmLabel: "确认删除",
      danger: true,
    });
    if (!ok) return;
    setBusy(`delete-${target.id}`);
    try {
      await api(`/v1/users/${target.id}`, { method: "DELETE" });
      toast("用户已删除");
      await loadUsers();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <h2>平台用户管理</h2>
          <p>
            仅平台超级管理员可见：管理全局账号、超级管理员身份与 OA 工号（<code>employee_no</code>）唯一映射，支持预置 SSO 账号、离职停用与强制下线。
          </p>
        </div>
        <div className="page-actions">
          <div className="segmented" role="tablist" aria-label="用户管理视图">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "users"}
              className={tab === "users" ? "active" : ""}
              onClick={() => setTab("users")}
            >
              用户列表
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "audit"}
              className={tab === "audit" ? "active" : ""}
              onClick={() => setTab("audit")}
            >
              认证审计日志
            </button>
          </div>
          {tab === "users" && (
            <button type="button" className="btn btn-primary" onClick={openCreateModal}>
              <PlusIcon />
              <span>新增 / 预置用户</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <section className="readiness-grid readiness-grid-4">
        <div className="readiness-card">
          <div>
            <small style={{ color: "var(--ink-3)", display: "block" }}>总用户数</small>
            <strong className="num" style={{ fontSize: 22 }}>{stats.total}</strong>
          </div>
          <span className="badge badge-neutral">平台账号</span>
        </div>
        <div className="readiness-card">
          <div>
            <small style={{ color: "var(--ink-3)", display: "block" }}>管理员</small>
            <strong className="num" style={{ fontSize: 22 }}>{stats.admins}</strong>
          </div>
          <span className="badge badge-emerald">
            <ShieldIcon width={12} height={12} />
            可配系统
          </span>
        </div>
        <div className="readiness-card">
          <div>
            <small style={{ color: "var(--ink-3)", display: "block" }}>已绑定 OA 工号</small>
            <strong className="num" style={{ fontSize: 22 }}>{stats.withEmployeeNo}</strong>
          </div>
          <span className="badge badge-indigo">wec-work 映射</span>
        </div>
        <div className="readiness-card">
          <div>
            <small style={{ color: "var(--ink-3)", display: "block" }}>已停用账号</small>
            <strong className="num" style={{ fontSize: 22 }}>{stats.disabled}</strong>
          </div>
          <span className={`badge ${stats.disabled > 0 ? "badge-amber" : "badge-neutral"}`}>
            {stats.disabled > 0 ? "拒绝登录" : "全部正常"}
          </span>
        </div>
      </section>

      {tab === "users" ? (
        <div className="card">
          <div className="card-head users-toolbar">
            <div className="search-input-wrap">
              <SearchIcon />
              <input
                className="input"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索姓名、用户名、OA 工号、部门或邮箱…"
              />
            </div>
            <div className="users-filters">
              <select
                className="inline-select"
                aria-label="按角色筛选"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value as "" | UserRole)}
              >
                <option value="">全部角色</option>
                <option value="admin">管理员</option>
                <option value="user">普通成员</option>
              </select>
              <select
                className="inline-select"
                aria-label="按状态筛选"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as "" | "active" | "disabled")}
              >
                <option value="">全部状态</option>
                <option value="active">正常</option>
                <option value="disabled">已停用</option>
              </select>
            </div>
          </div>

          <div className="users-table-wrap">
            {loading ? (
              <div style={{ padding: 24, color: "var(--ink-3)", textAlign: "center" }}>正在加载用户列表…</div>
            ) : users.length === 0 ? (
              <div style={{ padding: 40, color: "var(--ink-3)", textAlign: "center" }}>没有匹配的用户记录</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>成员</th>
                    <th>OA 工号</th>
                    <th>角色</th>
                    <th>来源 &amp; 部门</th>
                    <th>状态 &amp; 会话</th>
                    <th>订阅源</th>
                    <th>MCP 令牌</th>
                    <th>最近登录</th>
                    <th style={{ textAlign: "right" }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((item) => {
                    const isSelf = item.id === currentUser.id;
                    return (
                      <tr key={item.id} className={item.disabled ? "row-muted" : ""}>
                        <td>
                          <div className="user-cell">
                            <span className="account-avatar">{(item.displayName || item.username).slice(0, 1).toUpperCase()}</span>
                            <div>
                              <strong>
                                {item.displayName}
                                {isSelf && (
                                  <span className="badge badge-neutral" style={{ marginLeft: 6 }}>
                                    当前账号
                                  </span>
                                )}
                              </strong>
                              <small>
                                @{item.username}
                                {item.email ? ` · ${item.email}` : ""}
                              </small>
                            </div>
                          </div>
                        </td>
                        <td>
                          {item.employeeNo ? (
                            <code className="emp-code">{item.employeeNo}</code>
                          ) : (
                            <span style={{ color: "var(--ink-4)", fontSize: 12.5 }}>未绑定</span>
                          )}
                        </td>
                        <td>
                          <span className={`badge ${item.role === "admin" ? "badge-emerald" : "badge-neutral"}`}>
                            {item.role === "admin" ? "管理员" : "普通成员"}
                          </span>
                        </td>
                        <td>
                          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                            <span className={`badge ${item.authSource === "wec_work" ? "badge-indigo" : "badge-neutral"}`} style={{ width: "fit-content" }}>
                              {item.authSource === "wec_work" ? "wec-work SSO" : "本地账号"}
                            </span>
                            {item.department && (
                              <small style={{ color: "var(--ink-3)", fontSize: 12 }}>{item.department}</small>
                            )}
                          </div>
                        </td>
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span className={`badge ${item.disabled ? "badge-crimson" : "badge-emerald"}`}>
                              <i className="badge-dot" />
                              {item.disabled ? "已停用" : "正常"}
                            </span>
                            {(item.activeSessionCount ?? 0) > 0 && (
                              <span className="badge badge-neutral num">{item.activeSessionCount} 在线</span>
                            )}
                          </div>
                        </td>
                        <td>
                          {(() => {
                            const personalCount = item.personalSourceCount ?? 0;
                            const totalCount = item.sourceCount ?? personalCount;
                            const teamExtra = Math.max(0, totalCount - personalCount);
                            const alertCount = item.alertSourceCount ?? 0;
                            return (
                              <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                                {personalCount > 0 ? (
                                  <button
                                    type="button"
                                    className="users-source-trigger"
                                    title={
                                      teamExtra > 0
                                        ? `个人空间 ${personalCount} 个订阅源，所属团队空间另有 ${teamExtra} 个订阅源（点击查看详情）`
                                        : `个人空间 ${personalCount} 个订阅源（点击查看详情）`
                                    }
                                    onClick={() => setSourceDrawerUser(item)}
                                  >
                                    <span className="badge badge-emerald num">
                                      {personalCount} 来源{teamExtra > 0 ? ` · +${teamExtra}` : ""}
                                    </span>
                                  </button>
                                ) : teamExtra > 0 ? (
                                  <button
                                    type="button"
                                    className="users-source-trigger"
                                    title={`个人空间暂无订阅，所属团队空间共有 ${teamExtra} 个订阅源（点击查看详情）`}
                                    onClick={() => setSourceDrawerUser(item)}
                                  >
                                    <span className="badge badge-indigo num">团队 {teamExtra}</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="users-source-trigger"
                                    title="点击查看该用户的订阅源工作空间"
                                    onClick={() => setSourceDrawerUser(item)}
                                  >
                                    <span style={{ color: "var(--ink-4)", fontSize: 12.5 }}>暂无订阅</span>
                                  </button>
                                )}
                                {alertCount > 0 && (
                                  <button
                                    type="button"
                                    className="users-source-trigger"
                                    title={`该用户所属空间有 ${alertCount} 个异常或限流的订阅源（点击排查）`}
                                    onClick={() => setSourceDrawerUser(item)}
                                  >
                                    <span className="badge badge-crimson num">{alertCount} 异常</span>
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td>
                          {(() => {
                            const personalCount = item.personalActiveTokenCount ?? 0;
                            const totalCount = item.activeTokenCount ?? personalCount;
                            const teamExtra = Math.max(0, totalCount - personalCount);
                            if (personalCount > 0) {
                              return (
                                <span
                                  className="badge badge-emerald num"
                                  title={
                                    teamExtra > 0
                                      ? `个人空间 ${personalCount} 个有效令牌，所属团队空间另有 ${teamExtra} 个有效令牌`
                                      : `个人空间 ${personalCount} 个有效令牌`
                                  }
                                >
                                  {personalCount} 有效{teamExtra > 0 ? ` · +${teamExtra}` : ""}
                                </span>
                              );
                            }
                            if (teamExtra > 0) {
                              return (
                                <span
                                  className="badge badge-indigo num"
                                  title={`个人空间未配置，所属团队空间共有 ${teamExtra} 个有效令牌`}
                                >
                                  团队 {teamExtra}
                                </span>
                              );
                            }
                            return (
                              <span style={{ color: "var(--ink-4)", fontSize: 12.5 }}>未配置</span>
                            );
                          })()}
                        </td>
                        <td className="num" style={{ color: "var(--ink-3)", fontSize: 12.5, whiteSpace: "nowrap" }}>
                          {formatDate(item.lastLoginAt)}
                        </td>
                        <td>
                          <div className="row-actions">
                            <button
                              type="button"
                              className="btn btn-soft btn-xs"
                              title={`查看「${item.displayName}」个人空间与团队空间的订阅源及收录文章`}
                              onClick={() => setSourceDrawerUser(item)}
                            >
                              订阅源
                            </button>
                            <button
                              type="button"
                              className="btn btn-soft btn-xs"
                              title={`为「${item.displayName}」配置个人空间或团队空间的 MCP 服务令牌`}
                              onClick={() => setTokenDrawerUser(item)}
                            >
                              MCP 令牌
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              title="编辑成员与角色"
                              onClick={() => openEditModal(item)}
                            >
                              <EditIcon />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              title={item.hasPassword ? "重置本地密码" : "设置本地密码"}
                              onClick={() => {
                                setResetTarget(item);
                                setResetPwd("");
                              }}
                            >
                              <KeyIcon />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              title="强制下线（吊销会话）"
                              disabled={busy === `revoke-${item.id}`}
                              onClick={() => void revokeSessions(item)}
                            >
                              <LogoutIcon />
                            </button>
                            {!isSelf && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-xs"
                                  disabled={busy === `toggle-${item.id}`}
                                  onClick={() => void toggleDisabled(item)}
                                >
                                  {item.disabled ? "启用" : "停用"}
                                </button>
                                <button
                                  type="button"
                                  className="icon-btn danger"
                                  title="删除用户"
                                  disabled={busy === `delete-${item.id}`}
                                  onClick={() => void deleteUser(item)}
                                >
                                  <TrashIcon />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="card-head">
            <div>
              <h3>认证与权限审计日志</h3>
              <p>记录最近 100 条登录、SSO 账号映射、登出及权限变更事件（不记录任何密钥或令牌）。</p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadAudit()}>
              刷新日志
            </button>
          </div>
          <div className="users-table-wrap">
            {loading ? (
              <div style={{ padding: 24, color: "var(--ink-3)", textAlign: "center" }}>正在加载审计日志…</div>
            ) : auditLogs.length === 0 ? (
              <div style={{ padding: 40, color: "var(--ink-3)", textAlign: "center" }}>暂无审计记录</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>事件</th>
                    <th>目标账号 / OA 工号</th>
                    <th>操作人</th>
                    <th>来源 IP</th>
                    <th>详情</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => {
                    const meta = AUDIT_LABELS[log.eventType] ?? { label: log.eventType, tone: "neutral" };
                    const detailEntries = Object.entries(log.detail ?? {}).filter(
                      ([, v]) => v !== undefined && v !== null && v !== "",
                    );
                    return (
                      <tr key={log.id}>
                        <td className="num" style={{ color: "var(--ink-3)", fontSize: 12.5, whiteSpace: "nowrap" }}>
                          {formatDate(log.createdAt)}
                        </td>
                        <td>
                          <span className={`badge badge-${meta.tone}`}>{meta.label}</span>
                        </td>
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span>{log.userDisplayName || log.userUsername || "—"}</span>
                            {log.employeeNo && <code className="emp-code">{log.employeeNo}</code>}
                          </div>
                        </td>
                        <td style={{ color: "var(--ink-2)", fontSize: 13 }}>
                          {log.actorDisplayName || "系统/本人"}
                        </td>
                        <td className="num" style={{ color: "var(--ink-3)", fontSize: 12.5 }}>
                          {log.ipAddress || "—"}
                        </td>
                        <td style={{ color: "var(--ink-3)", fontSize: 12.5, maxWidth: 280 }}>
                          {detailEntries.length > 0
                            ? detailEntries.map(([k, v]) => `${k}=${String(v)}`).join(" · ")
                            : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* Create / Edit Modal */}
      {editorMode && (
        <Modal
          title={editorMode.mode === "create" ? "新增 / 预置用户" : `编辑用户：${editorMode.target.displayName}`}
          onClose={() => setEditorMode(null)}
          wide
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setEditorMode(null)}>
                取消
              </button>
              <button type="submit" form="user-editor-form" className="btn btn-primary" disabled={busy === "save-user"}>
                {busy === "save-user" ? "保存中…" : "保存"}
              </button>
            </>
          }
        >
          <form id="user-editor-form" className="auth-form" onSubmit={(event) => void submitEditor(event)}>
            <div className="form-grid-2">
              <div>
                <label className="field-label" htmlFor="u-username">用户名</label>
                <input
                  id="u-username"
                  className="input"
                  required
                  disabled={editorMode.mode === "edit"}
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  placeholder="如 zhangsan 或 w00123"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="u-display-name">显示姓名</label>
                <input
                  id="u-display-name"
                  className="input"
                  required
                  value={form.displayName}
                  onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                  placeholder="张三"
                />
              </div>
            </div>

            <div className="form-grid-2">
              <div>
                <label className="field-label" htmlFor="u-emp-no">OA 工号（employee_no）</label>
                <input
                  id="u-emp-no"
                  className="input"
                  value={form.employeeNo}
                  onChange={(e) => setForm({ ...form, employeeNo: e.target.value })}
                  placeholder="如 W00123（全局唯一，自动转大写）"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="u-role">平台角色</label>
                <select
                  id="u-role"
                  className="select"
                  value={form.role}
                  onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
                >
                  <option value="user">普通成员（可使用情报分析与报告投递配置）</option>
                  <option value="admin">管理员（拥有全部系统配置与用户管理权限）</option>
                </select>
              </div>
            </div>

            <div className="form-grid-2">
              <div>
                <label className="field-label" htmlFor="u-dept">部门（可选）</label>
                <input
                  id="u-dept"
                  className="input"
                  value={form.department}
                  onChange={(e) => setForm({ ...form, department: e.target.value })}
                  placeholder="研发中心"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="u-email">邮箱（可选）</label>
                <input
                  id="u-email"
                  className="input"
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  placeholder="name@example.com"
                />
              </div>
            </div>

            {editorMode.mode === "create" && (
              <div>
                <label className="field-label" htmlFor="u-password">本地初始密码（可选，留空则为纯 SSO 预置账号）</label>
                <input
                  id="u-password"
                  className="input"
                  type="password"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  placeholder="至少 8 位；留空则仅支持 wec-work 统一认证登录"
                  autoComplete="new-password"
                />
              </div>
            )}
          </form>
        </Modal>
      )}

      {/* Reset Password Modal */}
      {resetTarget && (
        <Modal
          title={`重置本地密码：${resetTarget.displayName}`}
          onClose={() => setResetTarget(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setResetTarget(null)}>
                取消
              </button>
              <button type="submit" form="reset-pwd-form" className="btn btn-primary" disabled={busy === "reset-pwd"}>
                {busy === "reset-pwd" ? "保存中…" : "确认重置"}
              </button>
            </>
          }
        >
          <form id="reset-pwd-form" className="auth-form" onSubmit={(event) => void submitResetPassword(event)}>
            <p style={{ margin: 0, fontSize: 13.5, color: "var(--ink-2)" }}>
              设置新密码后，该用户当前所有活跃会话将被自动吊销。
            </p>
            <div>
              <label className="field-label" htmlFor="reset-pwd-input">新密码（至少 8 位）</label>
              <input
                id="reset-pwd-input"
                className="input"
                type="password"
                required
                minLength={8}
                value={resetPwd}
                onChange={(e) => setResetPwd(e.target.value)}
                placeholder="请输入新密码"
                autoComplete="new-password"
              />
            </div>
          </form>
        </Modal>
      )}

      {/* User MCP Service Tokens Drawer */}
      {tokenDrawerUser && (
        <UserServiceTokensDrawer
          user={tokenDrawerUser}
          onClose={() => setTokenDrawerUser(null)}
          onOpenFullPage={(userId) => navigate("settings", { tab: "tokens", userId })}
          onMutated={() => void loadUsers()}
        />
      )}

      {/* User Sources Read-Only Drawer */}
      {sourceDrawerUser && (
        <UserSourcesDrawer
          user={sourceDrawerUser}
          onClose={() => setSourceDrawerUser(null)}
          onOpenFullPage={(userId) => navigate("sources", { view: "users", userId })}
        />
      )}
    </div>
  );
}
