"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, relativeTime } from "../../lib/api";
import type {
  AdminCreateServiceTokenResult,
  AdminRevealServiceTokenResult,
  AdminServiceTokenItem,
  AdminServiceTokensListResponse,
  AdminServiceTokenTargetsResponse,
  ServiceTokenUsageResult,
} from "../../lib/types";
import { useConfirm } from "../ui/ConfirmDialog";
import {
  BuildingIcon,
  CopyIcon,
  HistoryIcon,
  KeyIcon,
  PlusIcon,
  SearchIcon,
  ShieldIcon,
  SyncIcon,
  TrashIcon,
  UsersIcon,
} from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";
import {
  buildOctopConnectorJson,
  copyRevealedTokenSecret,
  formatTokenExpiryDate,
  resolveMcpEndpointHint,
  RevealedTokenState,
  SCOPE_LABEL_MAP,
  ServiceTokenRevealModal,
  ServiceTokenUsageModal,
  ServiceTokenWorkspacePanel,
  TENANT_ROLE_LABELS,
  WorkspaceTokenTarget,
} from "./ServiceTokenWorkspacePanel";

type AdminTokenViewMode = "current" | "delegate" | "overview";
type AdminTargetKind = "user" | "team";
const PERSONAL_WORKSPACE_KEY = "__personal__";

function formatOwnerLabel(item: {
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
}): string {
  const parts: string[] = [];
  if (item.owner_display_name) parts.push(item.owner_display_name);
  else if (item.owner_username) parts.push(`@${item.owner_username}`);
  if (item.owner_employee_no) parts.push(item.owner_employee_no);
  return parts.join(" · ");
}

export function ServiceTokensSettingsSection({
  workspaceLabel,
  currentTenantId,
  currentTenantType,
  isPlatformAdmin,
  canManageCurrentTenantTokens,
  siteOrigin,
  initialTargetUserId,
  initialTargetTenantId,
  onCopy,
  onActiveCountChange,
  onAdminTotalActiveChange,
}: {
  workspaceLabel: string;
  currentTenantId?: string | null;
  currentTenantType?: "personal" | "team";
  isPlatformAdmin: boolean;
  canManageCurrentTenantTokens: boolean;
  siteOrigin: string;
  initialTargetUserId?: string;
  initialTargetTenantId?: string;
  onCopy: (text: string, label: string) => void;
  onActiveCountChange?: (activeCount: number) => void;
  onAdminTotalActiveChange?: (totalActive: number) => void;
}) {
  const { toast } = useToast();
  const { confirm } = useConfirm();

  const [adminView, setAdminView] = useState<AdminTokenViewMode>(() => {
    if (!isPlatformAdmin) return "current";
    if (initialTargetUserId || initialTargetTenantId || !canManageCurrentTenantTokens) {
      return "delegate";
    }
    return "current";
  });

  // Admin targets state
  const [targets, setTargets] = useState<AdminServiceTokenTargetsResponse | null>(null);
  const [targetsLoading, setTargetsLoading] = useState(false);
  const [targetKind, setTargetKind] = useState<AdminTargetKind>("user");
  const [targetSearch, setTargetSearch] = useState("");
  const [selectedUserId, setSelectedUserId] = useState(initialTargetUserId ?? "");
  const [selectedUserWorkspaceId, setSelectedUserWorkspaceId] = useState<string>(PERSONAL_WORKSPACE_KEY);
  const [selectedTeamTenantId, setSelectedTeamTenantId] = useState(initialTargetTenantId ?? "");

  // Overview state
  const [overviewTokens, setOverviewTokens] = useState<AdminServiceTokenItem[]>([]);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewSearch, setOverviewSearch] = useState("");
  const [overviewTypeFilter, setOverviewTypeFilter] = useState<"all" | "personal" | "team">("all");
  const [overviewStatusFilter, setOverviewStatusFilter] = useState<"all" | "active" | "expired">("all");
  const [overviewBusy, setOverviewBusy] = useState("");
  const [overviewRevealed, setOverviewRevealed] = useState<RevealedTokenState | null>(null);
  const [overviewUsageTarget, setOverviewUsageTarget] = useState<AdminServiceTokenItem | null>(null);
  const [overviewUsageData, setOverviewUsageData] = useState<ServiceTokenUsageResult | null>(null);
  const [overviewUsageLoading, setOverviewUsageLoading] = useState(false);

  const mcpEndpointHint = useMemo(() => resolveMcpEndpointHint(siteOrigin), [siteOrigin]);

  const loadTargets = useCallback(async () => {
    if (!isPlatformAdmin) return;
    setTargetsLoading(true);
    try {
      const data = await api<AdminServiceTokenTargetsResponse>("/v1/admin/service-tokens/targets");
      setTargets(data);
      onAdminTotalActiveChange?.(data.stats.total_active_tokens);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setTargetsLoading(false);
    }
  }, [isPlatformAdmin, onAdminTotalActiveChange, toast]);

  const loadOverview = useCallback(async () => {
    if (!isPlatformAdmin) return;
    setOverviewLoading(true);
    try {
      const data = await api<AdminServiceTokensListResponse>("/v1/admin/service-tokens");
      setOverviewTokens(data.items ?? []);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setOverviewLoading(false);
    }
  }, [isPlatformAdmin, toast]);

  useEffect(() => {
    if (isPlatformAdmin) {
      void loadTargets();
    }
  }, [isPlatformAdmin, loadTargets]);

  useEffect(() => {
    if (isPlatformAdmin && adminView === "overview") {
      void loadOverview();
    }
  }, [adminView, isPlatformAdmin, loadOverview]);

  // Apply deep-link params when provided
  useEffect(() => {
    if (!isPlatformAdmin) return;
    if (initialTargetUserId) {
      setAdminView("delegate");
      setTargetKind("user");
      setSelectedUserId(initialTargetUserId);
      setSelectedUserWorkspaceId(PERSONAL_WORKSPACE_KEY);
    } else if (initialTargetTenantId && targets) {
      setAdminView("delegate");
      const matchedTeam = targets.team_tenants.find((t) => t.id === initialTargetTenantId);
      if (matchedTeam) {
        setTargetKind("team");
        setSelectedTeamTenantId(matchedTeam.id);
      } else {
        const matchedOwner = targets.users.find((u) => u.personal_tenant?.id === initialTargetTenantId);
        if (matchedOwner) {
          setTargetKind("user");
          setSelectedUserId(matchedOwner.id);
          setSelectedUserWorkspaceId(PERSONAL_WORKSPACE_KEY);
        }
      }
    }
  }, [initialTargetTenantId, initialTargetUserId, isPlatformAdmin, targets]);

  // Ensure a valid default selection when targets load
  useEffect(() => {
    if (!targets) return;
    if (targetKind === "user") {
      if (!selectedUserId || !targets.users.some((u) => u.id === selectedUserId)) {
        const preferred =
          targets.users.find((u) => !u.disabled && u.role !== "admin") ??
          targets.users.find((u) => !u.disabled) ??
          targets.users[0];
        if (preferred) {
          setSelectedUserId(preferred.id);
          setSelectedUserWorkspaceId(PERSONAL_WORKSPACE_KEY);
        }
      }
    } else if (!selectedTeamTenantId || !targets.team_tenants.some((t) => t.id === selectedTeamTenantId)) {
      const preferredTeam = targets.team_tenants.find((t) => !t.disabled) ?? targets.team_tenants[0];
      if (preferredTeam) {
        setSelectedTeamTenantId(preferredTeam.id);
      }
    }
  }, [selectedTeamTenantId, selectedUserId, targetKind, targets]);

  // Keep adminView valid if permissions change
  useEffect(() => {
    if (!isPlatformAdmin && adminView !== "current") {
      setAdminView("current");
    } else if (isPlatformAdmin && !canManageCurrentTenantTokens && adminView === "current") {
      setAdminView("delegate");
    }
  }, [adminView, canManageCurrentTenantTokens, isPlatformAdmin]);

  const filteredUsers = useMemo(() => {
    const list = targets?.users ?? [];
    const q = targetSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter((u) =>
      [
        u.display_name,
        u.username,
        u.employee_no ?? "",
        u.department ?? "",
        u.email ?? "",
        u.personal_tenant?.name ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [targetSearch, targets?.users]);

  const filteredTeams = useMemo(() => {
    const list = targets?.team_tenants ?? [];
    const q = targetSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter((t) =>
      [
        t.name,
        t.owner_display_name ?? "",
        t.owner_username ?? "",
        t.owner_employee_no ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [targetSearch, targets?.team_tenants]);

  const activeUser = useMemo(() => {
    return (
      filteredUsers.find((u) => u.id === selectedUserId) ??
      filteredUsers[0] ??
      null
    );
  }, [filteredUsers, selectedUserId]);

  const activeTeam = useMemo(() => {
    return (
      filteredTeams.find((t) => t.id === selectedTeamTenantId) ??
      filteredTeams[0] ??
      null
    );
  }, [filteredTeams, selectedTeamTenantId]);

  const delegateTarget = useMemo<WorkspaceTokenTarget | null>(() => {
    if (targetKind === "user") {
      if (!activeUser) return null;
      const userOwnerLabel = `${activeUser.display_name}${activeUser.employee_no ? ` · ${activeUser.employee_no}` : ` · @${activeUser.username}`}`;
      if (selectedUserWorkspaceId !== PERSONAL_WORKSPACE_KEY) {
        const team = activeUser.team_tenants.find((t) => t.id === selectedUserWorkspaceId);
        if (team) {
          return {
            mode: "admin",
            tenantId: team.id,
            userId: activeUser.id,
            workspaceName: team.name,
            workspaceType: "team",
            ownerLabel: `成员：${userOwnerLabel}（${TENANT_ROLE_LABELS[team.role]}）`,
            defaultTokenNameHint: `octop-team-${activeUser.username}`,
            disabledReason: team.disabled ? "该团队工作空间已停用，无法创建或轮换服务令牌" : null,
          };
        }
      }
      const personal = activeUser.personal_tenant;
      const fallbackWorkspaceName = `${(activeUser.display_name || activeUser.username).trim()}的工作空间`;
      return {
        mode: "admin",
        tenantId: personal?.id ?? null,
        userId: activeUser.id,
        workspaceName: personal?.name ?? fallbackWorkspaceName,
        workspaceType: "personal",
        ownerLabel: userOwnerLabel,
        defaultTokenNameHint: `octop-${activeUser.username}`,
        disabledReason: activeUser.disabled
          ? "该用户账号已停用，无法为其个人空间创建或轮换服务令牌"
          : personal?.disabled
            ? "该用户的个人工作空间已停用，无法创建或轮换服务令牌"
            : null,
        uninitializedPersonalHint: !personal,
      };
    }

    if (!activeTeam) return null;
    const ownerLabel = formatOwnerLabel(activeTeam);
    return {
      mode: "admin",
      tenantId: activeTeam.id,
      workspaceName: activeTeam.name,
      workspaceType: "team",
      ownerLabel: ownerLabel ? `负责人：${ownerLabel}` : undefined,
      defaultTokenNameHint: "octop-team-collector",
      disabledReason: activeTeam.disabled ? "该团队工作空间已停用，无法创建或轮换服务令牌" : null,
    };
  }, [activeTeam, activeUser, selectedUserWorkspaceId, targetKind]);

  const selfTarget = useMemo<WorkspaceTokenTarget>(
    () => ({
      mode: "self",
      tenantId: currentTenantId ?? null,
      workspaceName: workspaceLabel.replace(/^「|」$/g, ""),
      workspaceType: currentTenantType,
      defaultTokenNameHint: "octop-source-collector",
    }),
    [currentTenantId, currentTenantType, workspaceLabel],
  );

  const filteredOverviewTokens = useMemo(() => {
    const q = overviewSearch.trim().toLowerCase();
    return overviewTokens.filter((item) => {
      if (overviewTypeFilter !== "all" && item.tenant_type !== overviewTypeFilter) return false;
      if (overviewStatusFilter !== "all" && item.status !== overviewStatusFilter) return false;
      if (!q) return true;
      return [
        item.name,
        item.token_prefix,
        item.tenant_name,
        item.owner_display_name ?? "",
        item.owner_username ?? "",
        item.owner_employee_no ?? "",
        item.created_by_display_name ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [overviewSearch, overviewStatusFilter, overviewTokens, overviewTypeFilter]);

  function jumpToTargetFromOverview(item: AdminServiceTokenItem) {
    setAdminView("delegate");
    setTargetSearch("");
    if (item.tenant_type === "personal") {
      setTargetKind("user");
      setSelectedUserId(item.owner_user_id);
      setSelectedUserWorkspaceId(PERSONAL_WORKSPACE_KEY);
    } else {
      setTargetKind("team");
      setSelectedTeamTenantId(item.tenant_id);
    }
  }

  function formatOverviewTargetContext(item: AdminServiceTokenItem): string {
    const typeTag = item.tenant_type === "team" ? "团队空间" : "个人空间";
    const owner = formatOwnerLabel(item);
    return owner ? `${typeTag} · ${item.tenant_name}（${owner}）` : `${typeTag} · ${item.tenant_name}`;
  }

  async function handleOverviewCopy(item: AdminServiceTokenItem, intent: "token" | "connector_json") {
    const busyKey = `${intent}:${item.id}`;
    setOverviewBusy(busyKey);
    try {
      const targetContextLabel = formatOverviewTargetContext(item);
      await copyRevealedTokenSecret<AdminRevealServiceTokenResult>({
        revealPath: `/v1/admin/service-tokens/${item.id}/reveal`,
        buildText: (revealed) =>
          intent === "connector_json"
            ? buildOctopConnectorJson(mcpEndpointHint, revealed.token)
            : revealed.token,
        onFallbackReveal: (revealed) =>
          setOverviewRevealed({
            ...revealed,
            fromReveal: true,
            revealIntent: intent,
            targetContextLabel,
          }),
        successMessage:
          intent === "connector_json"
            ? `已复制「${item.tenant_name}」的 Octop 连接 JSON`
            : `已复制服务令牌「${item.name}」`,
        fallbackMessage:
          intent === "connector_json"
            ? "浏览器拦截了自动复制，请在弹窗中点击「复制 Octop 连接 JSON」"
            : "浏览器拦截了自动复制，请在弹窗中点击「复制令牌」",
        toast,
      });
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setOverviewBusy("");
    }
  }

  async function handleOverviewRotate(item: AdminServiceTokenItem) {
    const expiryHint = item.expires_at ? "沿用原有效期时长" : "不限时";
    const ok = await confirm({
      title: `轮换「${item.tenant_name}」的服务令牌「${item.name}」`,
      description: `将生成一把具备相同权限（${expiryHint}）的新令牌，并立即移除旧令牌 ${item.token_prefix}…。请确认可同步更新对应 Octop 数字员工的连接配置。`,
      confirmLabel: "确认轮换",
    });
    if (!ok) return;

    setOverviewBusy(`rotate:${item.id}`);
    try {
      const rotated = await api<AdminCreateServiceTokenResult>(
        `/v1/admin/service-tokens/${item.id}/rotate`,
        { method: "POST" },
      );
      setOverviewRevealed({
        ...rotated,
        targetContextLabel: formatOverviewTargetContext(item),
      });
      toast("令牌已轮换，旧令牌已移除，请同步更新 Octop 连接配置");
      await Promise.all([loadOverview(), loadTargets()]);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setOverviewBusy("");
    }
  }

  async function handleOverviewDelete(item: AdminServiceTokenItem) {
    const ok = await confirm({
      title: `删除「${item.tenant_name}」的服务令牌「${item.name}」`,
      description: `删除后令牌 ${item.token_prefix}… 将立即失效并永久移除，使用该令牌的 Octop 数字员工将停止认证。`,
      danger: true,
      confirmLabel: "确认删除",
    });
    if (!ok) return;

    setOverviewBusy(`delete:${item.id}`);
    try {
      await api(`/v1/admin/service-tokens/${item.id}`, { method: "DELETE" });
      toast(`已删除令牌「${item.name}」`, "warn");
      await Promise.all([loadOverview(), loadTargets()]);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setOverviewBusy("");
    }
  }

  async function openOverviewUsage(item: AdminServiceTokenItem) {
    setOverviewUsageTarget(item);
    setOverviewUsageData(null);
    setOverviewUsageLoading(true);
    try {
      const stats = await api<ServiceTokenUsageResult>(`/v1/admin/service-tokens/${item.id}/usage`);
      setOverviewUsageData(stats);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setOverviewUsageLoading(false);
    }
  }

  // Non-platform-admin: clean self-service panel
  if (!isPlatformAdmin) {
    return (
      <div className="card settings-panel">
        <div className="card-head">
          <div>
            <h3>MCP 服务令牌</h3>
            <p>
              为工作空间 <strong>{workspaceLabel}</strong> 的 Octop 数字员工签发租户级 Bearer 令牌。
            </p>
          </div>
        </div>
        <ServiceTokenWorkspacePanel
          key={`self:${currentTenantId ?? ""}`}
          target={selfTarget}
          siteOrigin={siteOrigin}
          onCopy={onCopy}
          onActiveCountChange={onActiveCountChange}
        />
      </div>
    );
  }

  return (
    <div className="card settings-panel">
      <div className="card-head token-admin-head">
        <div>
          <h3>MCP 服务令牌</h3>
          <p>
            支持为当前空间 <strong>{workspaceLabel}</strong> 自助管理，也支持平台管理员集中为任意用户的个人空间及团队空间签发、复制 Octop 连接配置、轮换与吊销令牌。
          </p>
        </div>
        <div className="segmented token-admin-segmented" role="tablist" aria-label="MCP 服务令牌管理视角">
          {canManageCurrentTenantTokens && (
            <button
              type="button"
              role="tab"
              aria-selected={adminView === "current"}
              className={adminView === "current" ? "active" : ""}
              onClick={() => setAdminView("current")}
            >
              当前空间
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={adminView === "delegate"}
            className={adminView === "delegate" ? "active" : ""}
            onClick={() => setAdminView("delegate")}
          >
            为用户 / 空间配置
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={adminView === "overview"}
            className={adminView === "overview" ? "active" : ""}
            onClick={() => setAdminView("overview")}
          >
            全平台总览{targets ? ` (${targets.stats.total_active_tokens})` : ""}
          </button>
        </div>
      </div>

      {/* Mode 1: Current workspace */}
      {adminView === "current" && canManageCurrentTenantTokens && (
        <ServiceTokenWorkspacePanel
          key={`self:${currentTenantId ?? ""}`}
          target={selfTarget}
          siteOrigin={siteOrigin}
          onCopy={onCopy}
          onActiveCountChange={onActiveCountChange}
          onTokensMutated={() => void loadTargets()}
        />
      )}

      {/* Mode 2: Admin delegate for any user / workspace */}
      {adminView === "delegate" && (
        <>
          <div className="settings-section admin-token-picker-section">
            <div className="admin-token-picker-bar">
              <div className="segmented" role="tablist" aria-label="配置目标类型">
                <button
                  type="button"
                  role="tab"
                  aria-selected={targetKind === "user"}
                  className={targetKind === "user" ? "active" : ""}
                  onClick={() => {
                    setTargetKind("user");
                    setTargetSearch("");
                  }}
                >
                  <UsersIcon width={13} height={13} />
                  <span>按用户配置</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={targetKind === "team"}
                  className={targetKind === "team" ? "active" : ""}
                  onClick={() => {
                    setTargetKind("team");
                    setTargetSearch("");
                  }}
                >
                  <BuildingIcon width={13} height={13} />
                  <span>按团队空间 ({targets?.team_tenants.length ?? 0})</span>
                </button>
              </div>

              <div className="admin-token-picker-controls">
                <div className="search-input-wrap admin-token-search">
                  <SearchIcon />
                  <input
                    className="input"
                    value={targetSearch}
                    onChange={(event) => setTargetSearch(event.target.value)}
                    placeholder={
                      targetKind === "user"
                        ? "筛选姓名、OA 工号、用户名、部门…"
                        : "筛选团队空间名、负责人…"
                    }
                  />
                </div>

                {targetKind === "user" ? (
                  <select
                    className="select admin-token-target-select"
                    aria-label="选择目标用户"
                    disabled={targetsLoading || filteredUsers.length === 0}
                    value={activeUser?.id ?? ""}
                    onChange={(event) => {
                      setSelectedUserId(event.target.value);
                      setSelectedUserWorkspaceId(PERSONAL_WORKSPACE_KEY);
                    }}
                  >
                    {filteredUsers.length === 0 ? (
                      <option value="">无匹配用户</option>
                    ) : (
                      filteredUsers.map((u) => {
                        const personalCount = u.personal_tenant?.active_token_count ?? 0;
                        const statusTag = u.disabled
                          ? "已停用"
                          : !u.personal_tenant
                            ? "未登录/待初始化"
                            : personalCount > 0
                              ? `个人 ${personalCount} 有效`
                              : "未配置";
                        return (
                          <option key={u.id} value={u.id}>
                            {u.display_name}
                            {u.employee_no ? ` (${u.employee_no})` : ` (@${u.username})`} — {statusTag}
                          </option>
                        );
                      })
                    )}
                  </select>
                ) : (
                  <select
                    className="select admin-token-target-select"
                    aria-label="选择目标团队空间"
                    disabled={targetsLoading || filteredTeams.length === 0}
                    value={activeTeam?.id ?? ""}
                    onChange={(event) => setSelectedTeamTenantId(event.target.value)}
                  >
                    {filteredTeams.length === 0 ? (
                      <option value="">暂无匹配的团队空间</option>
                    ) : (
                      filteredTeams.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                          {t.owner_display_name ? ` · 负责人 ${t.owner_display_name}` : ""} —{" "}
                          {t.disabled ? "已停用" : `${t.active_token_count} 有效`}
                        </option>
                      ))
                    )}
                  </select>
                )}
              </div>
            </div>

            {/* Selected User Context Card + Workspace Switcher Pills */}
            {targetKind === "user" && activeUser && (
              <div className="admin-token-subject-card">
                <div className="admin-token-subject-head">
                  <div className="user-cell">
                    <span className="account-avatar">
                      {(activeUser.display_name || activeUser.username).slice(0, 1).toUpperCase()}
                    </span>
                    <div>
                      <strong style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span>{activeUser.display_name}</span>
                        {activeUser.employee_no && (
                          <code className="emp-code">{activeUser.employee_no}</code>
                        )}
                        <span className={`badge ${activeUser.role === "admin" ? "badge-emerald" : "badge-neutral"}`}>
                          {activeUser.role === "admin" ? "管理员" : "普通成员"}
                        </span>
                        {activeUser.disabled && (
                          <span className="badge badge-crimson">已停用</span>
                        )}
                      </strong>
                      <small>
                        @{activeUser.username}
                        {activeUser.department ? ` · ${activeUser.department}` : ""}
                        {activeUser.email ? ` · ${activeUser.email}` : ""}
                      </small>
                    </div>
                  </div>
                </div>

                <div className="admin-workspace-pills" role="tablist" aria-label="选择该用户的工作空间">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedUserWorkspaceId === PERSONAL_WORKSPACE_KEY}
                    className={`admin-workspace-pill ${selectedUserWorkspaceId === PERSONAL_WORKSPACE_KEY ? "active" : ""}`}
                    onClick={() => setSelectedUserWorkspaceId(PERSONAL_WORKSPACE_KEY)}
                  >
                    <span>个人空间 · {activeUser.personal_tenant?.name ?? `${activeUser.display_name}的工作空间`}</span>
                    <span className={`badge ${(activeUser.personal_tenant?.active_token_count ?? 0) > 0 ? "badge-emerald" : "badge-neutral"} num`}>
                      {activeUser.personal_tenant
                        ? `${activeUser.personal_tenant.active_token_count} 有效`
                        : "待初始化"}
                    </span>
                  </button>

                  {activeUser.team_tenants.map((team) => {
                    const active = selectedUserWorkspaceId === team.id;
                    return (
                      <button
                        key={team.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`admin-workspace-pill ${active ? "active" : ""}`}
                        onClick={() => setSelectedUserWorkspaceId(team.id)}
                      >
                        <BuildingIcon width={13} height={13} />
                        <span>{team.name}</span>
                        <small style={{ color: "var(--ink-3)" }}>{TENANT_ROLE_LABELS[team.role]}</small>
                        <span className={`badge ${team.active_token_count > 0 ? "badge-emerald" : "badge-neutral"} num`}>
                          {team.active_token_count} 有效
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Selected Team Workspace Card */}
            {targetKind === "team" && activeTeam && (
              <div className="admin-token-subject-card">
                <div className="admin-token-subject-head">
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span className="settings-nav-icon">
                      <BuildingIcon width={16} height={16} />
                    </span>
                    <div>
                      <strong style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", color: "var(--ink)" }}>
                        <span>{activeTeam.name}</span>
                        <span className="badge badge-indigo">团队空间</span>
                        {activeTeam.disabled && <span className="badge badge-crimson">已停用</span>}
                      </strong>
                      <small style={{ color: "var(--ink-3)" }}>
                        负责人：{formatOwnerLabel(activeTeam) || "—"} · {activeTeam.member_count} 名活跃成员
                      </small>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {targetsLoading && !targets ? (
            <div className="settings-section">
              <div className="skeleton-box" style={{ height: 180 }} />
            </div>
          ) : delegateTarget ? (
            <ServiceTokenWorkspacePanel
              key={
                targetKind === "user"
                  ? `user:${activeUser?.id ?? ""}:${selectedUserWorkspaceId}`
                  : `team:${activeTeam?.id ?? ""}`
              }
              target={delegateTarget}
              siteOrigin={siteOrigin}
              onCopy={onCopy}
              onTokensMutated={() => void loadTargets()}
            />
          ) : (
            <div className="settings-section" style={{ textAlign: "center", color: "var(--ink-3)", padding: "32px 16px" }}>
              {targetKind === "team" ? "当前平台尚无团队工作空间" : "当前暂无可配置的用户"}
            </div>
          )}
        </>
      )}

      {/* Mode 3: Platform-wide Overview */}
      {adminView === "overview" && (
        <div className="settings-section">
          {targets && (
            <div className="admin-token-kpi-strip">
              <div className="admin-token-kpi-item">
                <small>全平台有效令牌</small>
                <strong className="num">{targets.stats.total_active_tokens}</strong>
              </div>
              <div className="admin-token-kpi-item">
                <small>已配个人空间用户</small>
                <strong className="num">
                  {targets.stats.configured_users} / {targets.stats.total_users}
                </strong>
              </div>
              <div className="admin-token-kpi-item">
                <small>已配令牌团队空间</small>
                <strong className="num">
                  {targets.stats.configured_team_tenants} / {targets.stats.total_team_tenants}
                </strong>
              </div>
            </div>
          )}

          <div className="admin-token-overview-toolbar">
            <div className="search-input-wrap" style={{ flex: "1 1 240px", minWidth: 0 }}>
              <SearchIcon />
              <input
                className="input"
                value={overviewSearch}
                onChange={(event) => setOverviewSearch(event.target.value)}
                placeholder="搜索令牌名称、前缀、工作空间、用户姓名或 OA 工号…"
              />
            </div>
            <div className="admin-token-overview-filters">
              <select
                className="inline-select"
                aria-label="按空间类型筛选"
                value={overviewTypeFilter}
                onChange={(event) =>
                  setOverviewTypeFilter(event.target.value as "all" | "personal" | "team")
                }
              >
                <option value="all">全部空间类型</option>
                <option value="personal">仅个人空间</option>
                <option value="team">仅团队空间</option>
              </select>
              <select
                className="inline-select"
                aria-label="按状态筛选"
                value={overviewStatusFilter}
                onChange={(event) =>
                  setOverviewStatusFilter(event.target.value as "all" | "active" | "expired")
                }
              >
                <option value="all">全部状态</option>
                <option value="active">仅有效</option>
                <option value="expired">已过期</option>
              </select>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setAdminView("delegate")}
              >
                <PlusIcon width={14} height={14} />
                <span>为用户配置令牌</span>
              </button>
            </div>
          </div>

          <div className="data-table-wrap">
            {overviewLoading ? (
              <div style={{ padding: "8px 0" }}>
                <div className="skeleton-box" style={{ height: 160 }} />
              </div>
            ) : filteredOverviewTokens.length > 0 ? (
              <table className="modern-table">
                <thead>
                  <tr>
                    <th>令牌名称与前缀</th>
                    <th>归属空间与用户</th>
                    <th>权限范围</th>
                    <th>最近使用</th>
                    <th>过期时间</th>
                    <th>状态</th>
                    <th style={{ textAlign: "right" }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOverviewTokens.map((item) => {
                    const statusTone =
                      item.status === "active"
                        ? "emerald"
                        : item.status === "expired"
                          ? "amber"
                          : "neutral";
                    const statusLabel =
                      item.status === "active"
                        ? "有效"
                        : item.status === "expired"
                          ? "已过期"
                          : "已吊销";
                    const ownerLabel = formatOwnerLabel(item);
                    return (
                      <tr key={item.id}>
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <KeyIcon width={15} height={15} style={{ color: "var(--primary)", flexShrink: 0 }} />
                            <div style={{ minWidth: 0 }}>
                              <strong style={{ color: "var(--ink)", display: "block" }}>{item.name}</strong>
                              <code className="token-prefix-code">{item.token_prefix}…</code>
                            </div>
                          </div>
                        </td>
                        <td>
                          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                            <button
                              type="button"
                              className="token-workspace-link"
                              title="点击进入该空间配置与接入详情"
                              onClick={() => jumpToTargetFromOverview(item)}
                            >
                              <span className={`badge ${item.tenant_type === "team" ? "badge-indigo" : "badge-neutral"}`} style={{ fontSize: 11, padding: "0 6px" }}>
                                {item.tenant_type === "team" ? "团队" : "个人"}
                              </span>
                              <strong>{item.tenant_name}</strong>
                              {item.tenant_disabled && (
                                <span className="badge badge-crimson" style={{ fontSize: 11, padding: "0 6px" }}>
                                  已停用
                                </span>
                              )}
                            </button>
                            <small style={{ color: "var(--ink-3)", fontSize: 12 }}>
                              {ownerLabel || "—"}
                              {item.created_by_display_name && (
                                <> · 签发人：{item.created_by_display_name}</>
                              )}
                            </small>
                          </div>
                        </td>
                        <td>
                          <div className="token-scope-tags">
                            {item.scopes.map((scope) => (
                              <span
                                key={scope}
                                className="badge badge-neutral"
                                title={SCOPE_LABEL_MAP.get(scope) ?? scope}
                                style={{ fontSize: 11.5, padding: "1px 7px" }}
                              >
                                {scope}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td style={{ color: "var(--ink-2)", whiteSpace: "nowrap" }}>
                          {item.last_used_at ? relativeTime(item.last_used_at) : "尚未使用"}
                        </td>
                        <td className="num" style={{ color: "var(--ink-2)", whiteSpace: "nowrap" }}>
                          {formatTokenExpiryDate(item.expires_at)}
                        </td>
                        <td>
                          <span className={`badge badge-${statusTone}`}>
                            {statusTone !== "neutral" && <i className="badge-dot" />}
                            {statusLabel}
                          </span>
                        </td>
                        <td>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 4, whiteSpace: "nowrap" }}>
                            {item.status === "active" && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-soft btn-sm"
                                  disabled={Boolean(overviewBusy) || item.can_copy === false}
                                  title={
                                    item.can_copy === false
                                      ? "旧版令牌无加密副本，请先轮换"
                                      : "复制完整服务令牌"
                                  }
                                  onClick={() => void handleOverviewCopy(item, "token")}
                                >
                                  <CopyIcon width={13} height={13} />
                                  <span>{overviewBusy === `token:${item.id}` ? "复制中…" : "复制"}</span>
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  disabled={Boolean(overviewBusy) || item.can_copy === false}
                                  title="复制包含该令牌的 Octop 自定义 MCP 连接 JSON"
                                  onClick={() => void handleOverviewCopy(item, "connector_json")}
                                >
                                  <span>{overviewBusy === `connector_json:${item.id}` ? "…" : "JSON"}</span>
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              disabled={Boolean(overviewBusy)}
                              onClick={() => void openOverviewUsage(item)}
                            >
                              <HistoryIcon width={13} height={13} />
                              <span>统计</span>
                            </button>
                            {item.status === "active" && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                disabled={Boolean(overviewBusy) || item.tenant_disabled}
                                onClick={() => void handleOverviewRotate(item)}
                              >
                                <SyncIcon
                                  width={13}
                                  height={13}
                                  className={overviewBusy === `rotate:${item.id}` ? "spin" : ""}
                                />
                                <span>轮换</span>
                              </button>
                            )}
                            <button
                              type="button"
                              className="icon-btn danger"
                              disabled={Boolean(overviewBusy)}
                              title="删除令牌"
                              aria-label={`删除 ${item.name}`}
                              onClick={() => void handleOverviewDelete(item)}
                            >
                              <TrashIcon />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <div style={{ padding: "32px 16px", textAlign: "center", color: "var(--ink-3)" }}>
                <ShieldIcon width={22} height={22} style={{ marginBottom: 8, opacity: 0.6 }} />
                <strong style={{ display: "block", fontSize: 14.5, color: "var(--ink)", marginBottom: 6 }}>
                  {overviewTokens.length === 0 ? "全平台尚未签发任何 MCP 服务令牌" : "没有符合筛选条件的令牌"}
                </strong>
                <span>
                  可切换至「为用户 / 空间配置」，直接为用户或团队空间创建令牌并一键复制 Octop 连接 JSON。
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {overviewRevealed && (
        <ServiceTokenRevealModal
          revealedToken={overviewRevealed}
          mcpEndpointHint={mcpEndpointHint}
          onCopy={onCopy}
          onClose={() => setOverviewRevealed(null)}
        />
      )}

      {overviewUsageTarget && (
        <ServiceTokenUsageModal
          targetName={overviewUsageTarget.name}
          targetSubLabel={formatOverviewTargetContext(overviewUsageTarget)}
          loading={overviewUsageLoading}
          data={overviewUsageData}
          onClose={() => setOverviewUsageTarget(null)}
        />
      )}
    </div>
  );
}
