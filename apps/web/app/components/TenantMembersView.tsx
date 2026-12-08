"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { api, formatDate } from "../lib/api";
import type {
  AuthAuditLogItem,
  PermissionDefinition,
  TenantDirectoryUser,
  TenantInvitationItem,
  TenantMemberItem,
  TenantPermission,
  TenantRole,
} from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import { useConfirm } from "./ui/ConfirmDialog";
import {
  BuildingIcon,
  CopyIcon,
  EditIcon,
  LinkIcon,
  LogoutIcon,
  PlusIcon,
  ShieldIcon,
  TrashIcon,
} from "./ui/Icons";
import { Modal } from "./ui/Modal";
import { useToast } from "./ui/ToastProvider";

const ROLE_LABELS: Record<TenantRole, string> = {
  owner: "所有者",
  admin: "管理员",
  editor: "分析员",
  viewer: "只读成员",
};

const ROLE_BADGE_TONE: Record<TenantRole, string> = {
  owner: "badge-emerald",
  admin: "badge-indigo",
  editor: "badge-neutral",
  viewer: "badge-neutral",
};

const TENANT_AUDIT_LABELS: Record<string, { label: string; tone: string }> = {
  "tenant.created": { label: "创建空间", tone: "emerald" },
  "tenant.updated": { label: "修改空间名称", tone: "neutral" },
  "tenant.switched": { label: "切换进入", tone: "neutral" },
  "tenant.ownership_transferred": { label: "转让所有权", tone: "amber" },
  "tenant.deleted": { label: "解散空间", tone: "crimson" },
  "tenant.member.added": { label: "添加成员", tone: "emerald" },
  "tenant.member.updated": { label: "调整角色权限", tone: "indigo" },
  "tenant.member.removed": { label: "移除成员", tone: "crimson" },
  "tenant.member.left": { label: "成员退出", tone: "amber" },
  "tenant.invitation.created": { label: "创建邀请链接", tone: "indigo" },
  "tenant.invitation.pre_created": { label: "预邀请 OA 工号", tone: "indigo" },
  "tenant.invitation.revoked": { label: "撤销邀请", tone: "amber" },
  "tenant.invitation.accepted": { label: "接受链接加入", tone: "emerald" },
  "tenant.invitation.auto_redeemed": { label: "OA 登录自动入组", tone: "emerald" },
  "service_token.created": { label: "签发 MCP 服务令牌", tone: "emerald" },
  "service_token.revealed": { label: "复制 MCP 服务令牌", tone: "indigo" },
  "service_token.revoked": { label: "删除/轮换 MCP 服务令牌", tone: "amber" },
};

function PermissionPicker({
  definitions,
  selected,
  actorPermissions,
  role,
  roleDefaults,
  onChange,
}: {
  definitions: PermissionDefinition[];
  selected: TenantPermission[];
  actorPermissions: TenantPermission[];
  role: Exclude<TenantRole, "owner">;
  roleDefaults: Record<TenantRole, TenantPermission[]>;
  onChange: (next: TenantPermission[]) => void;
}) {
  const actorSet = useMemo(() => new Set(actorPermissions), [actorPermissions]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const groups = useMemo(() => {
    const map = new Map<string, PermissionDefinition[]>();
    for (const def of definitions) {
      const list = map.get(def.group) ?? [];
      list.push(def);
      map.set(def.group, list);
    }
    return Array.from(map.entries());
  }, [definitions]);

  function toggle(code: TenantPermission) {
    if (!actorSet.has(code)) return;
    const next = new Set(selectedSet);
    if (next.has(code)) next.delete(code);
    else next.add(code);
    onChange(definitions.map((d) => d.code).filter((c) => next.has(c)));
  }

  return (
    <div className="perm-picker">
      <div className="perm-picker-head">
        <span>细粒度权限（已选 {selected.length} / {definitions.length}）</span>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          onClick={() => onChange([...(roleDefaults[role] ?? [])])}
        >
          恢复「{ROLE_LABELS[role]}」默认权限
        </button>
      </div>
      <div className="perm-group-list">
        {groups.map(([groupName, items]) => (
          <div key={groupName} className="perm-group">
            <div className="perm-group-title">{groupName}</div>
            <div className="perm-items-grid">
              {items.map((def) => {
                const checked = selectedSet.has(def.code);
                const allowed = actorSet.has(def.code);
                return (
                  <label
                    key={def.code}
                    className={`perm-check-item ${!allowed ? "disabled" : ""}`}
                    title={allowed ? def.description : "您自身不具备此权限，无法授予"}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!allowed}
                      onChange={() => toggle(def.code)}
                    />
                    <span>
                      <strong>{def.label}</strong>
                      <small>{def.description}</small>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function TenantMembersView() {
  const {
    user,
    currentTenant,
    membership,
    permissions: actorPermissions,
    permissionDefinitions,
    roleDefaults,
    hasPermission,
    refreshAuth,
  } = useAppShell();
  const { toast } = useToast();
  const { confirm } = useConfirm();

  const canManageMembers = hasPermission("members:manage");
  const canManageTenant = hasPermission("tenant:manage");
  const isOwner = membership?.role === "owner";

  const [tab, setTab] = useState<"members" | "invitations" | "audit">("members");
  const [members, setMembers] = useState<TenantMemberItem[]>([]);
  const [invitations, setInvitations] = useState<TenantInvitationItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuthAuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");

  // Add member modal
  const [addOpen, setAddOpen] = useState(false);
  const [dirQuery, setDirQuery] = useState("");
  const [dirResults, setDirResults] = useState<TenantDirectoryUser[]>([]);
  const [addEmployeeNo, setAddEmployeeNo] = useState("");
  const [addUserId, setAddUserId] = useState("");
  const [addSelectedLabel, setAddSelectedLabel] = useState("");
  const [addRole, setAddRole] = useState<Exclude<TenantRole, "owner">>("editor");
  const [addPerms, setAddPerms] = useState<TenantPermission[]>([]);
  const [addShowPerms, setAddShowPerms] = useState(false);

  // Edit member modal
  const [editingMember, setEditingMember] = useState<TenantMemberItem | null>(null);
  const [editRole, setEditRole] = useState<Exclude<TenantRole, "owner">>("editor");
  const [editPerms, setEditPerms] = useState<TenantPermission[]>([]);
  const [editStatus, setEditStatus] = useState<"active" | "disabled">("active");

  // Create invite link modal
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteRole, setInviteRole] = useState<Exclude<TenantRole, "owner">>("editor");
  const [invitePerms, setInvitePerms] = useState<TenantPermission[]>([]);
  const [inviteShowPerms, setInviteShowPerms] = useState(false);
  const [inviteMaxUses, setInviteMaxUses] = useState(10);
  const [inviteHours, setInviteHours] = useState(72);
  const [createdInviteUrl, setCreatedInviteUrl] = useState("");

  // Rename / Transfer modals
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferTargetUserId, setTransferTargetUserId] = useState("");

  const loadMembers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<{ items: TenantMemberItem[] }>("/v1/tenants/current/members");
      setMembers(res.items);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const loadInvitations = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<{ items: TenantInvitationItem[] }>("/v1/tenants/current/invitations");
      setInvitations(res.items);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<{ items: AuthAuditLogItem[] }>("/v1/tenants/current/audit-logs?limit=100");
      setAuditLogs(res.items);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (tab === "members") void loadMembers();
    else if (tab === "invitations") void loadInvitations();
    else void loadAudit();
  }, [loadAudit, loadInvitations, loadMembers, tab]);

  useEffect(() => {
    if (!addOpen || !canManageMembers) return;
    const q = dirQuery.trim();
    if (!q) {
      setDirResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      api<{ items: TenantDirectoryUser[] }>(`/v1/tenants/current/directory?q=${encodeURIComponent(q)}`)
        .then((res) => setDirResults(res.items))
        .catch(() => undefined);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [addOpen, canManageMembers, dirQuery]);

  function openAddModal() {
    setDirQuery("");
    setDirResults([]);
    setAddEmployeeNo("");
    setAddUserId("");
    setAddSelectedLabel("");
    setAddRole("editor");
    setAddPerms([...(roleDefaults.editor ?? [])]);
    setAddShowPerms(false);
    setAddOpen(true);
  }

  function openEditModal(member: TenantMemberItem) {
    if (member.role === "owner") return;
    setEditingMember(member);
    setEditRole(member.role);
    setEditPerms([...member.permissions]);
    setEditStatus(member.status);
  }

  function openInviteModal() {
    setInviteRole("editor");
    setInvitePerms([...(roleDefaults.editor ?? [])]);
    setInviteShowPerms(false);
    setInviteMaxUses(10);
    setInviteHours(72);
    setCreatedInviteUrl("");
    setInviteOpen(true);
  }

  async function submitAddMember(event: FormEvent) {
    event.preventDefault();
    if (!addUserId && !addEmployeeNo.trim()) {
      toast("请选择同事或输入 OA 工号", "error");
      return;
    }
    setBusy("add-member");
    try {
      const res = await api<{
        mode: "added" | "pre_invited";
        displayName?: string;
        employeeNo?: string;
      }>("/v1/tenants/current/members", {
        method: "POST",
        body: JSON.stringify({
          userId: addUserId || undefined,
          employeeNo: addUserId ? undefined : addEmployeeNo.trim().toUpperCase(),
          role: addRole,
          permissions: addPerms,
        }),
      });
      if (res.mode === "added") {
        toast(`已将「${res.displayName || res.employeeNo}」加入当前空间并立即生效`);
      } else {
        toast(`工号 ${res.employeeNo} 尚未登录过本平台，已生成定向预邀请，首次 OA 登录将自动入组`);
      }
      setAddOpen(false);
      await Promise.all([loadMembers(), loadInvitations()]);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function submitEditMember(event: FormEvent) {
    event.preventDefault();
    if (!editingMember) return;
    setBusy("edit-member");
    try {
      await api(`/v1/tenants/current/members/${editingMember.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          role: editRole,
          permissions: editPerms,
          status: editStatus,
        }),
      });
      toast(`已更新「${editingMember.displayName}」的角色与权限`);
      setEditingMember(null);
      await loadMembers();
      if (editingMember.userId === user.id) {
        await refreshAuth();
      }
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleRemoveMember(member: TenantMemberItem) {
    const ok = await confirm({
      title: `移出成员「${member.displayName}」`,
      description: `移出后「${member.displayName}」将立即失去访问「${currentTenant?.name}」所有数据的权限，其个人默认空间不受影响。`,
      confirmLabel: "确认移出",
      danger: true,
    });
    if (!ok) return;
    setBusy(`remove-${member.id}`);
    try {
      await api(`/v1/tenants/current/members/${member.id}`, { method: "DELETE" });
      toast(`已将「${member.displayName}」移出空间`);
      await loadMembers();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function submitCreateInvitation(event: FormEvent) {
    event.preventDefault();
    setBusy("create-invite");
    try {
      const res = await api<{ joinPath: string }>("/v1/tenants/current/invitations", {
        method: "POST",
        body: JSON.stringify({
          role: inviteRole,
          permissions: invitePerms,
          maxUses: inviteMaxUses,
          expiresInHours: inviteHours,
        }),
      });
      const fullUrl =
        typeof window !== "undefined" ? `${window.location.origin}${res.joinPath}` : res.joinPath;
      setCreatedInviteUrl(fullUrl);
      toast("邀请链接已生成，请复制分享给同事");
      if (tab === "invitations") await loadInvitations();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleRevokeInvitation(inv: TenantInvitationItem) {
    const ok = await confirm({
      title: "撤销邀请",
      description: "撤销后该邀请链接或预邀请将立即失效，已加入的成员不受影响。",
      confirmLabel: "确认撤销",
      danger: true,
    });
    if (!ok) return;
    setBusy(`revoke-${inv.id}`);
    try {
      await api(`/v1/tenants/current/invitations/${inv.id}`, { method: "DELETE" });
      toast("已撤销邀请");
      await loadInvitations();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function submitRename(event: FormEvent) {
    event.preventDefault();
    if (!renameValue.trim()) return;
    setBusy("rename");
    try {
      await api("/v1/tenants/current", {
        method: "PATCH",
        body: JSON.stringify({ name: renameValue.trim() }),
      });
      toast("工作空间名称已更新");
      setRenameOpen(false);
      await refreshAuth();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function submitTransfer(event: FormEvent) {
    event.preventDefault();
    if (!transferTargetUserId) return;
    setBusy("transfer");
    try {
      await api("/v1/tenants/current/transfer", {
        method: "POST",
        body: JSON.stringify({ targetUserId: transferTargetUserId }),
      });
      toast("空间所有权已成功转让，您当前已自动转为空间管理员");
      setTransferOpen(false);
      await Promise.all([refreshAuth(), loadMembers()]);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleLeaveTenant() {
    const ok = await confirm({
      title: `退出工作空间「${currentTenant?.name}」`,
      description: "退出后将自动切回您的个人默认空间，如需再次进入需要管理员重新邀请。",
      confirmLabel: "确认退出",
      danger: true,
    });
    if (!ok) return;
    setBusy("leave");
    try {
      await api("/v1/tenants/current/leave", { method: "POST" });
      toast("已退出工作空间，已切换回个人空间");
      await refreshAuth();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleDeleteTenant() {
    const ok = await confirm({
      title: `解散团队工作空间「${currentTenant?.name}」`,
      description: "解散后该空间下的所有分组、报告、定时推送计划、投递配置与私有文章将被永久清除，且不可恢复！",
      confirmLabel: "确认永久解散",
      danger: true,
    });
    if (!ok) return;
    setBusy("delete-tenant");
    try {
      await api("/v1/tenants/current", { method: "DELETE" });
      toast("团队工作空间已解散，已切回您的个人空间");
      await refreshAuth();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast("邀请链接已复制到剪贴板");
    } catch {
      toast("复制失败，请手动选中复制", "error");
    }
  }

  const activeMembers = members.filter((m) => m.status === "active");
  const transferableCandidates = activeMembers.filter((m) => m.userId !== user.id);

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2>{currentTenant?.name || "工作空间"} · 成员与权限</h2>
            <span className={`badge ${currentTenant?.type === "team" ? "badge-indigo" : "badge-emerald"}`}>
              <BuildingIcon width={12} height={12} />
              <span>{currentTenant?.type === "team" ? "团队空间" : "个人空间"}</span>
            </span>
          </div>
          <p>
            管理当前工作空间的成员角色与细粒度权限，支持按 OA 工号直接添加（立即生效）或通过邀请链接邀请同事加入。
          </p>
        </div>

        <div className="page-actions">
          {canManageTenant && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setRenameValue(currentTenant?.name || "");
                setRenameOpen(true);
              }}
            >
              <EditIcon width={14} height={14} />
              <span>重命名</span>
            </button>
          )}
          {canManageMembers && (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={openInviteModal}>
                <LinkIcon width={14} height={14} />
                <span>生成邀请链接</span>
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={openAddModal}>
                <PlusIcon width={14} height={14} />
                <span>添加成员</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Sub-navigation & space governance actions */}
      <div className="toolbar" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
        <div className="segmented" role="tablist" aria-label="空间管理视图">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "members"}
            className={tab === "members" ? "active" : ""}
            onClick={() => setTab("members")}
          >
            成员列表（{members.length}）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "invitations"}
            className={tab === "invitations" ? "active" : ""}
            onClick={() => setTab("invitations")}
          >
            邀请与预置
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "audit"}
            className={tab === "audit" ? "active" : ""}
            onClick={() => setTab("audit")}
          >
            空间操作日志
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {isOwner && transferableCandidates.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setTransferTargetUserId(transferableCandidates[0]?.userId ?? "");
                setTransferOpen(true);
              }}
            >
              <ShieldIcon width={14} height={14} />
              <span>转让所有权</span>
            </button>
          )}
          {isOwner && currentTenant?.type === "team" && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ color: "var(--crimson)" }}
              disabled={Boolean(busy)}
              onClick={() => void handleDeleteTenant()}
            >
              <TrashIcon width={14} height={14} />
              <span>解散空间</span>
            </button>
          )}
          {!isOwner && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ color: "var(--crimson)" }}
              disabled={Boolean(busy)}
              onClick={() => void handleLeaveTenant()}
            >
              <LogoutIcon width={14} height={14} />
              <span>退出空间</span>
            </button>
          )}
        </div>
      </div>

      {/* Tab 1: Members */}
      {tab === "members" && (
        <div className="card">
          <div className="users-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>成员</th>
                  <th>OA 工号</th>
                  <th>部门</th>
                  <th>空间角色</th>
                  <th>有效权限</th>
                  <th>状态</th>
                  <th>加入时间</th>
                  {canManageMembers && <th style={{ textAlign: "right" }}>操作</th>}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={canManageMembers ? 8 : 7} style={{ textAlign: "center", padding: 32, color: "var(--ink-3)" }}>
                      正在加载空间成员…
                    </td>
                  </tr>
                ) : members.length === 0 ? (
                  <tr>
                    <td colSpan={canManageMembers ? 8 : 7} style={{ textAlign: "center", padding: 32, color: "var(--ink-3)" }}>
                      暂无成员
                    </td>
                  </tr>
                ) : (
                  members.map((member) => {
                    const isSelf = member.userId === user.id;
                    const canOperate =
                      canManageMembers &&
                      member.role !== "owner" &&
                      (isOwner || member.role !== "admin");
                    const hasCustom = Boolean(member.customPermissions);

                    return (
                      <tr key={member.id} className={member.status !== "active" ? "row-muted" : ""}>
                        <td>
                          <div className="user-cell">
                            <span className="account-avatar">
                              {(member.displayName || member.username).slice(0, 1).toUpperCase()}
                            </span>
                            <div>
                              <strong>
                                {member.displayName}
                                {isSelf && (
                                  <span className="badge badge-neutral" style={{ marginLeft: 6, fontSize: 11 }}>
                                    我
                                  </span>
                                )}
                              </strong>
                              <small>@{member.username}</small>
                            </div>
                          </div>
                        </td>
                        <td>
                          {member.employeeNo ? (
                            <span className="emp-code">{member.employeeNo}</span>
                          ) : (
                            <span style={{ color: "var(--ink-4)" }}>—</span>
                          )}
                        </td>
                        <td>{member.department || <span style={{ color: "var(--ink-4)" }}>—</span>}</td>
                        <td>
                          <span className={`badge ${ROLE_BADGE_TONE[member.role]}`}>
                            {ROLE_LABELS[member.role]}
                          </span>
                        </td>
                        <td>
                          <span style={{ fontSize: 12.5, color: "var(--ink-2)" }}>
                            {member.permissions.length} 项权限
                          </span>
                          {hasCustom && (
                            <span className="badge badge-amber" style={{ marginLeft: 6, fontSize: 11 }}>
                              自定义
                            </span>
                          )}
                        </td>
                        <td>
                          <span className={`badge ${member.status === "active" ? "badge-emerald" : "badge-crimson"}`}>
                            {member.status === "active" ? "正常" : "已停用"}
                          </span>
                        </td>
                        <td style={{ whiteSpace: "nowrap", color: "var(--ink-3)", fontSize: 12.5 }}>
                          {formatDate(member.joinedAt)}
                        </td>
                        {canManageMembers && (
                          <td>
                            <div className="row-actions">
                              {canOperate ? (
                                <>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-xs"
                                    onClick={() => openEditModal(member)}
                                  >
                                    <EditIcon width={13} height={13} />
                                    <span>权限</span>
                                  </button>
                                  {!isSelf && (
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-xs"
                                      style={{ color: "var(--crimson)" }}
                                      disabled={busy === `remove-${member.id}`}
                                      onClick={() => void handleRemoveMember(member)}
                                    >
                                      <TrashIcon width={13} height={13} />
                                      <span>移出</span>
                                    </button>
                                  )}
                                </>
                              ) : (
                                <span style={{ fontSize: 12, color: "var(--ink-4)" }}>
                                  {member.role === "owner" ? "空间所有者" : "仅所有者可调"}
                                </span>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Invitations */}
      {tab === "invitations" && (
        <div className="card">
          <div className="users-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>类型</th>
                  <th>目标对象</th>
                  <th>授予角色与权限</th>
                  <th>使用进度</th>
                  <th>有效期至</th>
                  <th>状态</th>
                  <th>创建人</th>
                  {canManageMembers && <th style={{ textAlign: "right" }}>操作</th>}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={canManageMembers ? 8 : 7} style={{ textAlign: "center", padding: 32, color: "var(--ink-3)" }}>
                      正在加载邀请记录…
                    </td>
                  </tr>
                ) : invitations.length === 0 ? (
                  <tr>
                    <td colSpan={canManageMembers ? 8 : 7} style={{ textAlign: "center", padding: 32, color: "var(--ink-3)" }}>
                      暂无有效邀请链接或待兑现工号预邀请
                    </td>
                  </tr>
                ) : (
                  invitations.map((inv) => (
                    <tr key={inv.id} className={!inv.active ? "row-muted" : ""}>
                      <td>
                        <span className={`badge ${inv.inviteType === "link" ? "badge-indigo" : "badge-emerald"}`}>
                          {inv.inviteType === "link" ? "邀请链接" : "工号预邀请"}
                        </span>
                      </td>
                      <td>
                        {inv.targetEmployeeNo ? (
                          <span className="emp-code">{inv.targetEmployeeNo}</span>
                        ) : (
                          <span style={{ color: "var(--ink-3)", fontSize: 13 }}>持链接成员</span>
                        )}
                      </td>
                      <td>
                        <span className={`badge ${ROLE_BADGE_TONE[inv.role]}`}>{ROLE_LABELS[inv.role]}</span>
                        <span style={{ marginLeft: 6, fontSize: 12.5, color: "var(--ink-3)" }}>
                          {inv.permissions.length} 项权限
                        </span>
                      </td>
                      <td className="num">
                        {inv.usedCount} / {inv.maxUses === 0 ? "不限" : inv.maxUses}
                      </td>
                      <td style={{ whiteSpace: "nowrap", fontSize: 12.5, color: "var(--ink-3)" }}>
                        {formatDate(inv.expiresAt)}
                      </td>
                      <td>
                        <span className={`badge ${inv.active ? "badge-emerald" : "badge-neutral"}`}>
                          {inv.active ? "有效" : inv.expired ? "已过期" : "已用完"}
                        </span>
                      </td>
                      <td>{inv.createdByName || "—"}</td>
                      {canManageMembers && (
                        <td>
                          <div className="row-actions">
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              style={{ color: "var(--crimson)" }}
                              disabled={busy === `revoke-${inv.id}`}
                              onClick={() => void handleRevokeInvitation(inv)}
                            >
                              撤销
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: Tenant Audit Logs */}
      {tab === "audit" && (
        <div className="card">
          <div className="users-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>事件</th>
                  <th>涉及成员</th>
                  <th>操作人</th>
                  <th>详情</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: "center", padding: 32, color: "var(--ink-3)" }}>
                      正在加载空间操作日志…
                    </td>
                  </tr>
                ) : auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: "center", padding: 32, color: "var(--ink-3)" }}>
                      暂无日志记录
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((log) => {
                    const meta = TENANT_AUDIT_LABELS[log.eventType] ?? {
                      label: log.eventType,
                      tone: "neutral",
                    };
                    return (
                      <tr key={log.id}>
                        <td style={{ whiteSpace: "nowrap", fontSize: 12.5, color: "var(--ink-3)" }}>
                          {formatDate(log.createdAt)}
                        </td>
                        <td>
                          <span className={`badge badge-${meta.tone}`}>{meta.label}</span>
                        </td>
                        <td>
                          {log.userDisplayName || log.employeeNo || <span style={{ color: "var(--ink-4)" }}>—</span>}
                        </td>
                        <td>{log.actorDisplayName || <span style={{ color: "var(--ink-4)" }}>系统</span>}</td>
                        <td style={{ fontSize: 12.5, color: "var(--ink-3)" }}>
                          {Object.keys(log.detail ?? {}).length > 0
                            ? Object.entries(log.detail)
                                .map(([k, v]) => `${k}: ${String(v)}`)
                                .join(" · ")
                            : "—"}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal: Add Member */}
      {addOpen && (
        <Modal
          title="添加空间成员"
          wide
          onClose={() => setAddOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setAddOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                form="add-tenant-member-form"
                className="btn btn-primary"
                disabled={busy === "add-member" || (!addUserId && !addEmployeeNo.trim())}
              >
                {busy === "add-member" ? "添加中…" : "确认添加"}
              </button>
            </>
          }
        >
          <form
            id="add-tenant-member-form"
            className="auth-form"
            onSubmit={(event) => void submitAddMember(event)}
          >
            <div>
              <label className="field-label" htmlFor="member-dir-search">
                搜索已登录同事（姓名 / 用户名 / OA 工号）
              </label>
              <input
                id="member-dir-search"
                className="input"
                value={dirQuery}
                onChange={(event) => setDirQuery(event.target.value)}
                placeholder="输入姓名或工号关键词实时检索…"
              />
              {dirResults.length > 0 && (
                <div className="directory-dropdown">
                  {dirResults.map((candidate) => (
                    <button
                      key={candidate.id}
                      type="button"
                      className="directory-item"
                      disabled={candidate.isMember}
                      onClick={() => {
                        setAddUserId(candidate.id);
                        setAddEmployeeNo(candidate.employeeNo ?? "");
                        setAddSelectedLabel(
                          `${candidate.displayName}${candidate.employeeNo ? `（${candidate.employeeNo}）` : ""}`,
                        );
                        setDirQuery("");
                        setDirResults([]);
                      }}
                    >
                      <span>
                        <strong>{candidate.displayName}</strong>
                        <small>
                          @{candidate.username}
                          {candidate.employeeNo ? ` · ${candidate.employeeNo}` : ""}
                          {candidate.department ? ` · ${candidate.department}` : ""}
                        </small>
                      </span>
                      {candidate.isMember ? (
                        <span className="badge badge-neutral">已在空间中</span>
                      ) : (
                        <span className="badge badge-emerald">选择</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
              {addSelectedLabel && (
                <div className="inline-alert ok" style={{ marginTop: 8, justifyContent: "space-between" }}>
                  <span>已选择：{addSelectedLabel}（添加后立即生效）</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => {
                      setAddUserId("");
                      setAddSelectedLabel("");
                    }}
                  >
                    清除
                  </button>
                </div>
              )}
            </div>

            {!addUserId && (
              <div>
                <label className="field-label" htmlFor="member-emp-no">
                  或直接输入 OA 工号（未登录过的新同事将自动创建预邀请）
                </label>
                <input
                  id="member-emp-no"
                  className="input"
                  value={addEmployeeNo}
                  onChange={(event) => setAddEmployeeNo(event.target.value)}
                  placeholder="如：W00018（不区分大小写，自动转为大写）"
                />
              </div>
            )}

            <div>
              <label className="field-label" htmlFor="member-add-role">授予空间角色</label>
              <select
                id="member-add-role"
                className="select"
                value={addRole}
                onChange={(event) => {
                  const nextRole = event.target.value as Exclude<TenantRole, "owner">;
                  setAddRole(nextRole);
                  setAddPerms([...(roleDefaults[nextRole] ?? [])]);
                }}
              >
                {isOwner && <option value="admin">管理员 — 可管理成员、权限与本空间投递配置</option>}
                <option value="editor">分析员 — 可管理订阅、导入文章、生成/编辑/发送报告与使用助手</option>
                <option value="viewer">只读成员 — 仅浏览总览、文章与报告</option>
              </select>
            </div>

            <div>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setAddShowPerms((v) => !v)}
              >
                {addShowPerms ? "收起细粒度权限配置" : `自定义细粒度权限（当前已选 ${addPerms.length} 项）`}
              </button>
              {addShowPerms && (
                <PermissionPicker
                  definitions={permissionDefinitions}
                  selected={addPerms}
                  actorPermissions={actorPermissions}
                  role={addRole}
                  roleDefaults={roleDefaults}
                  onChange={setAddPerms}
                />
              )}
            </div>
          </form>
        </Modal>
      )}

      {/* Modal: Edit Member Role & Fine-grained Permissions */}
      {editingMember && (
        <Modal
          title={`调整成员权限 · ${editingMember.displayName}`}
          wide
          onClose={() => setEditingMember(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setEditingMember(null)}>
                取消
              </button>
              <button
                type="submit"
                form="edit-tenant-member-form"
                className="btn btn-primary"
                disabled={busy === "edit-member"}
              >
                {busy === "edit-member" ? "保存中…" : "保存权限"}
              </button>
            </>
          }
        >
          <form
            id="edit-tenant-member-form"
            className="auth-form"
            onSubmit={(event) => void submitEditMember(event)}
          >
            <div className="form-grid-2">
              <div>
                <label className="field-label" htmlFor="edit-member-role">空间角色</label>
                <select
                  id="edit-member-role"
                  className="select"
                  value={editRole}
                  onChange={(event) => {
                    const nextRole = event.target.value as Exclude<TenantRole, "owner">;
                    setEditRole(nextRole);
                    setEditPerms([...(roleDefaults[nextRole] ?? [])]);
                  }}
                >
                  {isOwner && <option value="admin">管理员</option>}
                  <option value="editor">分析员</option>
                  <option value="viewer">只读成员</option>
                </select>
              </div>
              <div>
                <label className="field-label" htmlFor="edit-member-status">成员状态</label>
                <select
                  id="edit-member-status"
                  className="select"
                  value={editStatus}
                  disabled={editingMember.userId === user.id}
                  onChange={(event) => setEditStatus(event.target.value as "active" | "disabled")}
                >
                  <option value="active">正常启用</option>
                  <option value="disabled">暂时停用（保留记录但禁止进入本空间）</option>
                </select>
              </div>
            </div>

            <PermissionPicker
              definitions={permissionDefinitions}
              selected={editPerms}
              actorPermissions={actorPermissions}
              role={editRole}
              roleDefaults={roleDefaults}
              onChange={setEditPerms}
            />
          </form>
        </Modal>
      )}

      {/* Modal: Create Invitation Link */}
      {inviteOpen && (
        <Modal
          title="生成工作空间邀请链接"
          wide
          onClose={() => setInviteOpen(false)}
          footer={
            createdInviteUrl ? (
              <>
                <button type="button" className="btn btn-secondary" onClick={() => setInviteOpen(false)}>
                  关闭
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void copyText(createdInviteUrl)}
                >
                  <CopyIcon width={14} height={14} />
                  <span>复制邀请链接</span>
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn-secondary" onClick={() => setInviteOpen(false)}>
                  取消
                </button>
                <button
                  type="submit"
                  form="create-invite-link-form"
                  className="btn btn-primary"
                  disabled={busy === "create-invite"}
                >
                  {busy === "create-invite" ? "生成中…" : "生成链接"}
                </button>
              </>
            )
          }
        >
          {createdInviteUrl ? (
            <div className="auth-form">
              <div className="inline-alert ok">
                邀请链接已生成（仅完整展示一次，请立即复制发送给同事）：
              </div>
              <div className="invite-link-box">
                <code>{createdInviteUrl}</code>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => void copyText(createdInviteUrl)}
                >
                  <CopyIcon width={13} height={13} />
                  <span>复制</span>
                </button>
              </div>
              <small style={{ color: "var(--ink-3)" }}>
                同事打开链接并完成 OA 登录后，即可一键加入「{currentTenant?.name}」，授予角色为「{ROLE_LABELS[inviteRole]}」。
              </small>
            </div>
          ) : (
            <form
              id="create-invite-link-form"
              className="auth-form"
              onSubmit={(event) => void submitCreateInvitation(event)}
            >
              <div className="form-grid-2">
                <div className="span-2">
                  <label className="field-label" htmlFor="invite-role">加入后默认角色</label>
                  <select
                    id="invite-role"
                    className="select"
                    value={inviteRole}
                    onChange={(event) => {
                      const nextRole = event.target.value as Exclude<TenantRole, "owner">;
                      setInviteRole(nextRole);
                      setInvitePerms([...(roleDefaults[nextRole] ?? [])]);
                    }}
                  >
                    {isOwner && <option value="admin">管理员</option>}
                    <option value="editor">分析员（可读写）</option>
                    <option value="viewer">只读成员</option>
                  </select>
                </div>
                <div>
                  <label className="field-label" htmlFor="invite-max-uses">最大使用人数（0 表示不限）</label>
                  <input
                    id="invite-max-uses"
                    className="input num"
                    type="number"
                    min={0}
                    max={500}
                    value={inviteMaxUses}
                    onChange={(event) => setInviteMaxUses(Number(event.target.value))}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="invite-hours">链接有效期（小时）</label>
                  <input
                    id="invite-hours"
                    className="input num"
                    type="number"
                    min={1}
                    max={2160}
                    value={inviteHours}
                    onChange={(event) => setInviteHours(Number(event.target.value))}
                  />
                </div>
              </div>

              <div>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => setInviteShowPerms((v) => !v)}
                >
                  {inviteShowPerms ? "收起细粒度权限" : `自定义被邀请人权限（当前 ${invitePerms.length} 项）`}
                </button>
                {inviteShowPerms && (
                  <PermissionPicker
                    definitions={permissionDefinitions}
                    selected={invitePerms}
                    actorPermissions={actorPermissions}
                    role={inviteRole}
                    roleDefaults={roleDefaults}
                    onChange={setInvitePerms}
                  />
                )}
              </div>
            </form>
          )}
        </Modal>
      )}

      {/* Modal: Rename Tenant */}
      {renameOpen && (
        <Modal
          title="重命名工作空间"
          onClose={() => setRenameOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setRenameOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                form="rename-tenant-form"
                className="btn btn-primary"
                disabled={busy === "rename" || !renameValue.trim()}
              >
                {busy === "rename" ? "保存中…" : "保存"}
              </button>
            </>
          }
        >
          <form id="rename-tenant-form" className="auth-form" onSubmit={(event) => void submitRename(event)}>
            <div>
              <label className="field-label" htmlFor="rename-tenant-input">新的工作空间名称</label>
              <input
                id="rename-tenant-input"
                className="input"
                required
                maxLength={64}
                value={renameValue}
                onChange={(event) => setRenameValue(event.target.value)}
                autoFocus
              />
            </div>
          </form>
        </Modal>
      )}

      {/* Modal: Transfer Ownership */}
      {transferOpen && (
        <Modal
          title="转让工作空间所有权"
          onClose={() => setTransferOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setTransferOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                form="transfer-tenant-form"
                className="btn btn-danger"
                disabled={busy === "transfer" || !transferTargetUserId}
              >
                {busy === "transfer" ? "转让中…" : "确认转让"}
              </button>
            </>
          }
        >
          <form id="transfer-tenant-form" className="auth-form" onSubmit={(event) => void submitTransfer(event)}>
            <div className="inline-alert warn">
              转让后，对方将成为本空间新的「所有者」并获得全部管理权，您的角色将自动降为「管理员」。
            </div>
            <div>
              <label className="field-label" htmlFor="transfer-target-select">选择新的所有者</label>
              <select
                id="transfer-target-select"
                className="select"
                value={transferTargetUserId}
                onChange={(event) => setTransferTargetUserId(event.target.value)}
              >
                {transferableCandidates.map((candidate) => (
                  <option key={candidate.userId} value={candidate.userId}>
                    {candidate.displayName}（@{candidate.username}
                    {candidate.employeeNo ? ` · ${candidate.employeeNo}` : ""}）
                  </option>
                ))}
              </select>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
