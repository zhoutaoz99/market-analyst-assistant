"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, formatDate, relativeTime } from "../../lib/api";
import { SOURCE_STATUS_META } from "../../lib/markdown";
import type {
  AdminSourceItem,
  AdminSourcesListResponse,
  AdminSourceTargetsResponse,
} from "../../lib/types";
import {
  AlertIcon,
  BuildingIcon,
  ExternalIcon,
  GlobeIcon,
  InfoIcon,
  SearchIcon,
  SourcesIcon,
  SyncIcon,
  UsersIcon,
} from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";
import {
  AdminSourcesWorkspacePanel,
  WorkspaceSourcesTarget,
} from "./AdminSourcesWorkspacePanel";
import {
  AdminSourceArticlesDrawer,
  AdminSourceInfoDrawer,
  AdminSourceSyncDetailModal,
} from "./SourceInspectOverlays";
import {
  formatOwnerLabel,
  getSourceTypeMeta,
  isAlertSource,
  TENANT_ROLE_LABELS,
} from "./sourceMeta";

export type AdminSourcesMode = "users" | "overview";
type AdminTargetKind = "user" | "team";
const PERSONAL_WORKSPACE_KEY = "__personal__";

export function AdminSourcesSection({
  mode,
  initialTargetUserId,
  initialTargetTenantId,
  onSwitchMode,
  onStatsLoaded,
}: {
  mode: AdminSourcesMode;
  initialTargetUserId?: string;
  initialTargetTenantId?: string;
  onSwitchMode: (nextMode: AdminSourcesMode) => void;
  onStatsLoaded?: (stats: AdminSourceTargetsResponse["stats"]) => void;
}) {
  const { toast } = useToast();

  // Targets state (shared across "users" and "overview")
  const [targets, setTargets] = useState<AdminSourceTargetsResponse | null>(null);
  const [targetsLoading, setTargetsLoading] = useState(true);
  const [targetKind, setTargetKind] = useState<AdminTargetKind>("user");
  const [targetSearch, setTargetSearch] = useState("");
  const [selectedUserId, setSelectedUserId] = useState(initialTargetUserId ?? "");
  const [selectedUserWorkspaceId, setSelectedUserWorkspaceId] = useState<string>(PERSONAL_WORKSPACE_KEY);
  const [selectedTeamTenantId, setSelectedTeamTenantId] = useState(initialTargetTenantId ?? "");

  // Platform-wide overview state
  const [overviewSources, setOverviewSources] = useState<AdminSourceItem[]>([]);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewRefreshing, setOverviewRefreshing] = useState(false);
  const [overviewSearch, setOverviewSearch] = useState("");
  const [overviewSpaceFilter, setOverviewSpaceFilter] = useState<"all" | "personal" | "team">("all");
  const [overviewTypeFilter, setOverviewTypeFilter] = useState<"all" | "mp2rss" | "mcp" | "manual">("all");
  const [overviewStatusFilter, setOverviewStatusFilter] = useState<
    "all" | "alert" | "active" | "syncing" | "paused"
  >("all");

  // Overview overlays
  const [infoSource, setInfoSource] = useState<AdminSourceItem | null>(null);
  const [syncDetailSource, setSyncDetailSource] = useState<AdminSourceItem | null>(null);
  const [articlesSource, setArticlesSource] = useState<AdminSourceItem | null>(null);

  const loadTargets = useCallback(async () => {
    setTargetsLoading(true);
    try {
      const data = await api<AdminSourceTargetsResponse>("/v1/admin/sources/targets");
      setTargets(data);
      onStatsLoaded?.(data.stats);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setTargetsLoading(false);
    }
  }, [onStatsLoaded, toast]);

  const loadOverview = useCallback(
    async (silent = false) => {
      if (!silent) setOverviewLoading(true);
      try {
        const data = await api<AdminSourcesListResponse>("/v1/admin/sources");
        setOverviewSources(data.items ?? []);
      } catch (error) {
        toast((error as Error).message, "error");
      } finally {
        setOverviewLoading(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    void loadTargets();
  }, [loadTargets]);

  useEffect(() => {
    if (mode === "overview") {
      void loadOverview();
    }
  }, [loadOverview, mode]);

  const resolveDefaultWorkspaceKeyForUser = useCallback(
    (user: AdminSourceTargetsResponse["users"][number] | null | undefined): string => {
      if (!user) return PERSONAL_WORKSPACE_KEY;
      if (user.personal_tenant) return PERSONAL_WORKSPACE_KEY;
      if (user.team_tenants.length > 0) {
        const preferredTeam =
          user.team_tenants.find((t) => t.source_count > 0) ?? user.team_tenants[0];
        return preferredTeam.id;
      }
      return PERSONAL_WORKSPACE_KEY;
    },
    [],
  );

  // Apply deep-link target selection
  useEffect(() => {
    if (initialTargetUserId) {
      setTargetKind("user");
      setSelectedUserId(initialTargetUserId);
      const matchedUser = targets?.users.find((u) => u.id === initialTargetUserId);
      setSelectedUserWorkspaceId(resolveDefaultWorkspaceKeyForUser(matchedUser));
    } else if (initialTargetTenantId && targets) {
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
  }, [initialTargetTenantId, initialTargetUserId, resolveDefaultWorkspaceKeyForUser, targets]);

  // Ensure a sensible default selection once targets load
  useEffect(() => {
    if (!targets) return;
    if (targetKind === "user") {
      if (!selectedUserId || !targets.users.some((u) => u.id === selectedUserId)) {
        const preferred =
          targets.users.find((u) => !u.disabled && (u.personal_tenant?.source_count ?? 0) > 0 && u.role !== "admin") ??
          targets.users.find((u) => !u.disabled && (u.personal_tenant?.source_count ?? 0) > 0) ??
          targets.users.find((u) => !u.disabled && u.team_tenants.some((t) => t.source_count > 0)) ??
          targets.users.find((u) => !u.disabled && u.role !== "admin") ??
          targets.users[0];
        if (preferred) {
          setSelectedUserId(preferred.id);
          setSelectedUserWorkspaceId(resolveDefaultWorkspaceKeyForUser(preferred));
        }
      }
    } else if (!selectedTeamTenantId || !targets.team_tenants.some((t) => t.id === selectedTeamTenantId)) {
      const preferredTeam =
        targets.team_tenants.find((t) => !t.disabled && t.source_count > 0) ??
        targets.team_tenants.find((t) => !t.disabled) ??
        targets.team_tenants[0];
      if (preferredTeam) {
        setSelectedTeamTenantId(preferredTeam.id);
      }
    }
  }, [resolveDefaultWorkspaceKeyForUser, selectedTeamTenantId, selectedUserId, targetKind, targets]);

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
      [t.name, t.owner_display_name ?? "", t.owner_username ?? "", t.owner_employee_no ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [targetSearch, targets?.team_tenants]);

  const activeUser = useMemo(
    () => filteredUsers.find((u) => u.id === selectedUserId) ?? filteredUsers[0] ?? null,
    [filteredUsers, selectedUserId],
  );

  const activeTeam = useMemo(
    () => filteredTeams.find((t) => t.id === selectedTeamTenantId) ?? filteredTeams[0] ?? null,
    [filteredTeams, selectedTeamTenantId],
  );

  const selectedWorkspaceTarget = useMemo<WorkspaceSourcesTarget | null>(() => {
    if (targetKind === "user") {
      if (!activeUser) return null;
      const userOwnerLabel = `${activeUser.display_name}${
        activeUser.employee_no ? ` · ${activeUser.employee_no}` : ` · @${activeUser.username}`
      }`;
      if (selectedUserWorkspaceId !== PERSONAL_WORKSPACE_KEY) {
        const team = activeUser.team_tenants.find((t) => t.id === selectedUserWorkspaceId);
        if (team) {
          return {
            tenantId: team.id,
            userId: activeUser.id,
            workspaceName: team.name,
            workspaceType: "team",
            ownerLabel: `成员：${userOwnerLabel}（${TENANT_ROLE_LABELS[team.role]}）`,
            disabled: team.disabled,
          };
        }
      }
      const personal = activeUser.personal_tenant;
      const fallbackName = `${(activeUser.display_name || activeUser.username).trim()}的工作空间`;
      return {
        tenantId: personal?.id ?? null,
        userId: activeUser.id,
        workspaceName: personal?.name ?? fallbackName,
        workspaceType: "personal",
        ownerLabel: userOwnerLabel,
        disabled: personal?.disabled ?? activeUser.disabled,
        uninitializedPersonalHint: !personal,
      };
    }

    if (!activeTeam) return null;
    const ownerLabel = formatOwnerLabel(activeTeam);
    return {
      tenantId: activeTeam.id,
      workspaceName: activeTeam.name,
      workspaceType: "team",
      ownerLabel: ownerLabel ? `负责人：${ownerLabel}` : undefined,
      disabled: activeTeam.disabled,
    };
  }, [activeTeam, activeUser, selectedUserWorkspaceId, targetKind]);

  const filteredOverviewSources = useMemo(() => {
    const q = overviewSearch.trim().toLowerCase();
    return overviewSources.filter((item) => {
      if (overviewSpaceFilter !== "all" && item.tenant_type !== overviewSpaceFilter) return false;
      if (overviewTypeFilter !== "all" && getSourceTypeMeta(item).key !== overviewTypeFilter) return false;
      if (overviewStatusFilter === "paused" && item.enabled) return false;
      if (overviewStatusFilter === "alert" && !isAlertSource(item)) return false;
      if (
        overviewStatusFilter === "syncing" &&
        !(item.enabled && item.provider_status === "syncing")
      ) {
        return false;
      }
      if (
        overviewStatusFilter === "active" &&
        !(item.enabled && item.provider_status === "active")
      ) {
        return false;
      }
      if (!q) return true;
      return [
        item.name,
        item.site_name ?? "",
        item.site_url ?? "",
        item.skill ?? "",
        item.group_name ?? "",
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
  }, [
    overviewSearch,
    overviewSources,
    overviewSpaceFilter,
    overviewStatusFilter,
    overviewTypeFilter,
  ]);

  function jumpToTargetFromOverview(item: AdminSourceItem) {
    setTargetSearch("");
    if (item.tenant_type === "personal") {
      setTargetKind("user");
      setSelectedUserId(item.owner_user_id);
      setSelectedUserWorkspaceId(PERSONAL_WORKSPACE_KEY);
    } else {
      setTargetKind("team");
      setSelectedTeamTenantId(item.tenant_id);
    }
    onSwitchMode("users");
  }

  async function handleRefreshOverview() {
    if (overviewRefreshing) return;
    setOverviewRefreshing(true);
    try {
      await Promise.all([loadTargets(), loadOverview(true)]);
      toast("已刷新全平台订阅源数据");
    } finally {
      setOverviewRefreshing(false);
    }
  }

  if (mode === "users") {
    return (
      <div className="admin-sources-stack">
        <section className="card admin-token-picker-section" style={{ padding: 18 }}>
          <div className="admin-token-picker-bar">
            <div className="segmented" role="tablist" aria-label="查看维度">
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
                <span>按用户查看 ({targets?.users.length ?? 0})</span>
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
                    const nextId = event.target.value;
                    setSelectedUserId(nextId);
                    const nextUser = targets?.users.find((u) => u.id === nextId);
                    setSelectedUserWorkspaceId(resolveDefaultWorkspaceKeyForUser(nextUser));
                  }}
                >
                  {filteredUsers.length === 0 ? (
                    <option value="">无匹配用户</option>
                  ) : (
                    filteredUsers.map((u) => {
                      const personalCount = u.personal_tenant?.source_count ?? 0;
                      const teamTotal = u.team_tenants.reduce((sum, t) => sum + t.source_count, 0);
                      const statusTag = u.disabled
                        ? "已停用"
                        : personalCount > 0 || teamTotal > 0
                          ? `${u.personal_tenant ? `个人 ${personalCount} 来源` : "无个人空间"}${teamTotal > 0 ? ` · 团队 ${teamTotal}` : ""}`
                          : !u.personal_tenant
                            ? "未登录/待初始化"
                            : "暂无订阅";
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
                        {t.disabled ? "已停用" : `${t.source_count} 来源 / ${t.document_count} 篇`}
                      </option>
                    ))
                  )}
                </select>
              )}
            </div>
          </div>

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
                      {activeUser.disabled && <span className="badge badge-crimson">已停用</span>}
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
                  <span>
                    个人空间 · {activeUser.personal_tenant?.name ?? `${activeUser.display_name}的工作空间`}
                  </span>
                  <span
                    className={`badge ${
                      (activeUser.personal_tenant?.source_count ?? 0) > 0
                        ? "badge-emerald"
                        : "badge-neutral"
                    } num`}
                  >
                    {activeUser.personal_tenant
                      ? `${activeUser.personal_tenant.source_count} 来源`
                      : activeUser.team_tenants.length > 0
                        ? "未创建"
                        : "待初始化"}
                  </span>
                  {(activeUser.personal_tenant?.alert_source_count ?? 0) > 0 && (
                    <span className="badge badge-crimson num">
                      {activeUser.personal_tenant!.alert_source_count} 异常
                    </span>
                  )}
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
                      <span
                        className={`badge ${team.source_count > 0 ? "badge-emerald" : "badge-neutral"} num`}
                      >
                        {team.source_count} 来源
                      </span>
                      {team.alert_source_count > 0 && (
                        <span className="badge badge-crimson num">{team.alert_source_count} 异常</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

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
                      负责人：{formatOwnerLabel(activeTeam) || "—"} · {activeTeam.member_count} 名活跃成员 ·{" "}
                      {activeTeam.source_count} 个订阅源 · {activeTeam.document_count} 篇收录文章
                    </small>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>

        {targetsLoading && !targets ? (
          <div className="card" style={{ padding: 20 }}>
            <div className="skeleton-box" style={{ height: 180 }} />
          </div>
        ) : selectedWorkspaceTarget ? (
          <AdminSourcesWorkspacePanel
            key={
              targetKind === "user"
                ? `user:${activeUser?.id ?? ""}:${selectedUserWorkspaceId}`
                : `team:${activeTeam?.id ?? ""}`
            }
            target={selectedWorkspaceTarget}
          />
        ) : (
          <div className="card">
            <div className="admin-sources-empty">
              <SourcesIcon width={22} height={22} style={{ opacity: 0.55 }} />
              <strong>{targetKind === "team" ? "当前平台尚无团队工作空间" : "当前暂无可查看的用户"}</strong>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Platform-wide overview
  return (
    <div className="admin-sources-stack">
      {targets && (
        <section className="readiness-grid readiness-grid-4">
          <div className="readiness-card">
            <div>
              <small style={{ color: "var(--ink-3)", display: "block" }}>全平台订阅实例</small>
              <strong className="num" style={{ fontSize: 22 }}>
                {targets.stats.total_subscriptions}
              </strong>
              <small style={{ color: "var(--ink-3)", display: "block", marginTop: 2 }}>
                去重 {targets.stats.unique_sources} 来源 · {targets.stats.enabled_subscriptions} 启用
              </small>
            </div>
            <span className="badge badge-neutral">跨空间汇总</span>
          </div>

          <div className="readiness-card">
            <div>
              <small style={{ color: "var(--ink-3)", display: "block" }}>公众号 / 网站分布</small>
              <strong className="num" style={{ fontSize: 22 }}>
                {targets.stats.mp2rss_subscriptions} / {targets.stats.mcp_subscriptions}
              </strong>
              <small style={{ color: "var(--ink-3)", display: "block", marginTop: 2 }}>
                全平台累计收录 {targets.stats.total_documents.toLocaleString("zh-CN")} 篇文章
              </small>
            </div>
            <span className="badge badge-emerald">自动采集</span>
          </div>

          <button
            type="button"
            className={`readiness-card readiness-card-btn ${overviewStatusFilter === "alert" ? "is-active" : ""}`}
            onClick={() =>
              setOverviewStatusFilter((curr) => (curr === "alert" ? "all" : "alert"))
            }
            title="点击快速筛选全平台异常或限流的订阅源"
          >
            <div style={{ textAlign: "left" }}>
              <small style={{ color: "var(--ink-3)", display: "block" }}>异常 / 限流来源</small>
              <strong className="num" style={{ fontSize: 22 }}>
                {targets.stats.alert_subscriptions}
              </strong>
              <small style={{ color: "var(--ink-3)", display: "block", marginTop: 2 }}>
                {targets.stats.alert_subscriptions > 0 ? "点击筛选异常项" : "全平台运行健康"}
              </small>
            </div>
            <span
              className={`badge ${
                targets.stats.alert_subscriptions > 0 ? "badge-crimson" : "badge-emerald"
              }`}
            >
              {targets.stats.alert_subscriptions > 0 ? "需关注" : "全部正常"}
            </span>
          </button>

          <div className="readiness-card">
            <div>
              <small style={{ color: "var(--ink-3)", display: "block" }}>已订阅用户 / 团队</small>
              <strong className="num" style={{ fontSize: 22 }}>
                {targets.stats.users_with_sources}/{targets.stats.total_users}
              </strong>
              <small style={{ color: "var(--ink-3)", display: "block", marginTop: 2 }}>
                团队空间 {targets.stats.team_tenants_with_sources}/{targets.stats.total_team_tenants} 有订阅
              </small>
            </div>
            <span className="badge badge-indigo">空间覆盖</span>
          </div>
        </section>
      )}

      <section className="card">
        <div className="toolbar-row admin-sources-filter-row">
          <div className="search-input-wrap" style={{ flex: "1 1 240px", minWidth: 0 }}>
            <SearchIcon />
            <input
              className="input"
              value={overviewSearch}
              onChange={(event) => setOverviewSearch(event.target.value)}
              placeholder="搜索来源名称、网址、分组、工作空间、用户姓名或 OA 工号…"
            />
          </div>
          <div className="admin-token-overview-filters">
            <select
              className="inline-select"
              aria-label="按空间类型筛选"
              value={overviewSpaceFilter}
              onChange={(event) =>
                setOverviewSpaceFilter(event.target.value as "all" | "personal" | "team")
              }
            >
              <option value="all">全部空间</option>
              <option value="personal">仅个人空间</option>
              <option value="team">仅团队空间</option>
            </select>
            <select
              className="inline-select"
              aria-label="按来源类型筛选"
              value={overviewTypeFilter}
              onChange={(event) =>
                setOverviewTypeFilter(event.target.value as "all" | "mp2rss" | "mcp" | "manual")
              }
            >
              <option value="all">全部类型</option>
              <option value="mp2rss">公众号</option>
              <option value="mcp">行业网站</option>
              <option value="manual">手动导入</option>
            </select>
            <select
              className="inline-select"
              aria-label="按运行状态筛选"
              value={overviewStatusFilter}
              onChange={(event) =>
                setOverviewStatusFilter(
                  event.target.value as "all" | "alert" | "active" | "syncing" | "paused",
                )
              }
            >
              <option value="all">全部状态</option>
              <option value="alert">仅异常 / 限流</option>
              <option value="active">同步正常</option>
              <option value="syncing">采集中</option>
              <option value="paused">已暂停</option>
            </select>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={overviewLoading || overviewRefreshing}
              onClick={() => void handleRefreshOverview()}
            >
              <SyncIcon className={overviewRefreshing ? "spin" : ""} width={13} height={13} />
              <span>刷新</span>
            </button>
          </div>
        </div>

        <div className="data-table-wrap">
          {overviewLoading ? (
            <div style={{ padding: 20 }}>
              <div className="skeleton-box" style={{ height: 180 }} />
            </div>
          ) : filteredOverviewSources.length > 0 ? (
            <table className="modern-table admin-sources-table admin-sources-table-overview">
              <thead>
                <tr>
                  <th className="col-source">来源名称</th>
                  <th className="col-owner">归属空间与用户</th>
                  <th className="col-docs">收录文章</th>
                  <th className="col-sync">最近同步</th>
                  <th className="col-status">运行状态</th>
                  <th className="col-actions" style={{ textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredOverviewSources.map((source) => {
                  const isMp2Rss = source.provider === "mp2rss";
                  const isMcp = source.provider === "mcp" || source.platform === "web_site";
                  const isAutoSync = isMp2Rss || isMcp;
                  const typeMeta = getSourceTypeMeta(source);
                  const statusMeta = !source.enabled
                    ? { label: "已暂停", tone: "neutral" as const }
                    : SOURCE_STATUS_META[source.provider_status] ?? {
                        label: source.provider_status,
                        tone: "amber" as const,
                      };
                  const avatarColor =
                    source.group_color || (isMcp ? "#4f46e5" : isMp2Rss ? "#0f6e5d" : "#879691");
                  const syncDetail = source.last_error?.trim() ?? "";
                  const isErrorStatus =
                    source.provider_status === "degraded" || source.provider_status === "auth_required";
                  const isWarningStatus = source.provider_status === "rate_limited";
                  const detailBtnTone =
                    !syncDetail || !source.enabled || source.provider_status === "syncing"
                      ? ""
                      : isErrorStatus
                        ? "danger"
                        : "warn";
                  const ownerLabel = formatOwnerLabel(source);
                  const showCreator =
                    source.created_by_display_name &&
                    source.created_by_user_id &&
                    source.created_by_user_id !== source.owner_user_id;

                  return (
                    <tr key={source.tenant_source_id || `${source.tenant_id}:${source.id}`}>
                      <td className="col-source">
                        <div className="source-identity">
                          <span className="source-avatar" style={{ background: avatarColor }}>
                            {isMcp ? <GlobeIcon width={16} height={16} /> : source.name.slice(0, 1)}
                          </span>
                          <div className="admin-source-name-wrap">
                            <div className="admin-source-name-row">
                              <button
                                type="button"
                                className="source-name-trigger"
                                title={source.name}
                                onClick={() => setInfoSource(source)}
                              >
                                {source.name}
                              </button>
                              <span
                                className={`badge badge-${typeMeta.tone}`}
                                style={{ padding: "0 6px", fontSize: 11, flexShrink: 0 }}
                                title={typeMeta.title}
                              >
                                {typeMeta.label}
                              </span>
                              {isMcp && source.profile_status === "pending" && (
                                <span
                                  className="badge badge-amber"
                                  style={{ padding: "0 6px", fontSize: 11, flexShrink: 0 }}
                                >
                                  待探查
                                </span>
                              )}
                            </div>
                            {((isMcp && source.site_url) || source.group_name) && (
                              <div className="admin-source-sub-row">
                                {isMcp && source.site_url && (
                                  <a
                                    href={source.site_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="source-url-link"
                                    title={source.site_url}
                                  >
                                    <span>{source.site_url.replace(/^https?:\/\//, "")}</span>
                                    <ExternalIcon width={11} height={11} />
                                  </a>
                                )}
                                {source.group_name && (
                                  <span className="admin-group-inline">
                                    <i style={{ background: source.group_color || "#16a085" }} />
                                    <span>{source.group_name}</span>
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="col-owner">
                        <div className="admin-owner-cell">
                          <button
                            type="button"
                            className="token-workspace-link"
                            title="点击查看该工作空间的完整订阅源与分组"
                            onClick={() => jumpToTargetFromOverview(source)}
                          >
                            <span
                              className={`badge ${
                                source.tenant_type === "team" ? "badge-indigo" : "badge-neutral"
                              }`}
                              style={{ fontSize: 11, padding: "0 6px", flexShrink: 0 }}
                            >
                              {source.tenant_type === "team" ? "团队" : "个人"}
                            </span>
                            <strong className="admin-owner-tenant-name">{source.tenant_name}</strong>
                            {source.tenant_disabled && (
                              <span className="badge badge-crimson" style={{ fontSize: 11, padding: "0 6px", flexShrink: 0 }}>
                                已停用
                              </span>
                            )}
                          </button>
                          <small className="admin-owner-sub">
                            {ownerLabel || "—"}
                            {showCreator && <> · 添加人：{source.created_by_display_name}</>}
                          </small>
                        </div>
                      </td>

                      <td className="col-docs" style={{ whiteSpace: "nowrap" }}>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm num"
                          style={{ padding: "0 6px", color: "var(--primary)" }}
                          onClick={() => setArticlesSource(source)}
                        >
                          {source.document_count} 篇
                        </button>
                      </td>

                      <td className="col-sync" style={{ color: "var(--ink-2)", whiteSpace: "nowrap" }}>
                        {isAutoSync ? (
                          <div className="source-last-sync-cell">
                            <span
                              className="num"
                              title={source.last_success_at ? formatDate(source.last_success_at) : undefined}
                            >
                              {relativeTime(source.last_success_at)}
                            </span>
                            {source.last_success_at && typeof source.last_sync_created === "number" && (
                              <span
                                className={`source-sync-delta num ${
                                  source.last_sync_created > 0 ? "positive" : "zero"
                                }`}
                              >
                                {source.last_sync_created > 0
                                  ? `新增 ${source.last_sync_created} 篇`
                                  : "无新增"}
                              </span>
                            )}
                          </div>
                        ) : (
                          "手动导入"
                        )}
                      </td>

                      <td className="col-status">
                        <div className="source-status-cell">
                          <span className={`badge badge-${statusMeta.tone}`}>
                            {statusMeta.tone !== "neutral" && <i className="badge-dot" />}
                            {statusMeta.label}
                          </span>
                          {syncDetail && (
                            <button
                              type="button"
                              className={`source-detail-btn ${detailBtnTone}`}
                              title="查看同步诊断详情"
                              onClick={() => setSyncDetailSource(source)}
                            >
                              {source.enabled && (isErrorStatus || isWarningStatus) ? (
                                <AlertIcon width={12} height={12} />
                              ) : (
                                <InfoIcon width={12} height={12} />
                              )}
                              <span>诊断</span>
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="col-actions">
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 4, whiteSpace: "nowrap" }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() => setInfoSource(source)}
                          >
                            详情
                          </button>
                          <button
                            type="button"
                            className="btn btn-soft btn-xs"
                            onClick={() => setArticlesSource(source)}
                          >
                            文章
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="admin-sources-empty">
              <SourcesIcon width={22} height={22} style={{ opacity: 0.55 }} />
              <strong>
                {overviewSources.length === 0 ? "全平台尚未添加任何订阅源" : "没有符合筛选条件的订阅源"}
              </strong>
              <span>
                {overviewSources.length === 0
                  ? "平台用户在各自空间添加公众号或行业网站后，将统一在此汇总展示。"
                  : "请尝试调整空间类型、来源类型、状态筛选或搜索关键词。"}
              </span>
            </div>
          )}
        </div>
      </section>

      {infoSource && (
        <AdminSourceInfoDrawer
          source={infoSource}
          onClose={() => setInfoSource(null)}
          onOpenArticles={(item) => setArticlesSource(item)}
        />
      )}

      {syncDetailSource && (
        <AdminSourceSyncDetailModal
          source={syncDetailSource}
          onClose={() => setSyncDetailSource(null)}
        />
      )}

      {articlesSource && (
        <AdminSourceArticlesDrawer
          tenantId={articlesSource.tenant_id}
          workspaceName={articlesSource.tenant_name}
          workspaceType={articlesSource.tenant_type}
          ownerLabel={formatOwnerLabel(articlesSource) || undefined}
          source={articlesSource}
          onClose={() => setArticlesSource(null)}
        />
      )}
    </div>
  );
}
