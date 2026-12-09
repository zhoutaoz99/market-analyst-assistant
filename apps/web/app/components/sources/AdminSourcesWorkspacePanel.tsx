"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, formatDate, relativeTime } from "../../lib/api";
import { SOURCE_STATUS_META } from "../../lib/markdown";
import type {
  AdminSourceGroupItem,
  AdminSourceItem,
  AdminSourcesListResponse,
} from "../../lib/types";
import {
  AlertIcon,
  ArticlesIcon,
  BuildingIcon,
  ExternalIcon,
  GlobeIcon,
  InfoIcon,
  SearchIcon,
  SourcesIcon,
  SyncIcon,
} from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";
import {
  AdminSourceArticlesDrawer,
  AdminSourceInfoDrawer,
  AdminSourceSyncDetailModal,
} from "./SourceInspectOverlays";
import { getSourceTypeMeta, isAlertSource } from "./sourceMeta";

export interface WorkspaceSourcesTarget {
  tenantId: string | null;
  userId?: string;
  workspaceName: string;
  workspaceType: "personal" | "team";
  ownerLabel?: string;
  disabled?: boolean;
  uninitializedPersonalHint?: boolean;
}

export function AdminSourcesWorkspacePanel({
  target,
  embedded = false,
}: {
  target: WorkspaceSourcesTarget;
  embedded?: boolean;
}) {
  const { toast } = useToast();
  const [groups, setGroups] = useState<AdminSourceGroupItem[]>([]);
  const [sources, setSources] = useState<AdminSourceItem[]>([]);
  const [loading, setLoading] = useState(Boolean(target.tenantId));
  const [refreshing, setRefreshing] = useState(false);

  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [providerFilter, setProviderFilter] = useState<"all" | "mp2rss" | "mcp" | "manual">("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "alert" | "active" | "syncing" | "paused">("all");
  const [search, setSearch] = useState("");

  const [infoSource, setInfoSource] = useState<AdminSourceItem | null>(null);
  const [syncDetailSource, setSyncDetailSource] = useState<AdminSourceItem | null>(null);
  const [articlesContext, setArticlesContext] = useState<{
    source: AdminSourceItem | null;
  } | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!target.tenantId) {
        setGroups([]);
        setSources([]);
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      try {
        const res = await api<AdminSourcesListResponse>(
          `/v1/admin/sources?tenantId=${encodeURIComponent(target.tenantId)}`,
        );
        setGroups(res.groups ?? []);
        setSources(res.items ?? []);
      } catch (error) {
        toast((error as Error).message, "error");
      } finally {
        setLoading(false);
      }
    },
    [target.tenantId, toast],
  );

  useEffect(() => {
    setGroupFilter("all");
    setProviderFilter("all");
    setStatusFilter("all");
    setSearch("");
    setInfoSource(null);
    setSyncDetailSource(null);
    setArticlesContext(null);
    void load();
  }, [load]);

  async function handleRefresh() {
    if (refreshing || !target.tenantId) return;
    setRefreshing(true);
    try {
      await load(true);
      toast("已刷新订阅源数据");
    } finally {
      setRefreshing(false);
    }
  }

  const ungroupedCount = useMemo(() => sources.filter((s) => !s.group_id).length, [sources]);
  const totalDocuments = useMemo(
    () => sources.reduce((sum, item) => sum + (item.document_count ?? 0), 0),
    [sources],
  );
  const alertCount = useMemo(() => sources.filter(isAlertSource).length, [sources]);
  const enabledCount = useMemo(() => sources.filter((s) => s.enabled).length, [sources]);

  const filteredSources = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sources.filter((source) => {
      if (groupFilter === "ungrouped" && source.group_id) return false;
      if (groupFilter !== "all" && groupFilter !== "ungrouped" && source.group_id !== groupFilter) {
        return false;
      }
      if (providerFilter !== "all" && getSourceTypeMeta(source).key !== providerFilter) {
        return false;
      }
      if (statusFilter === "paused" && source.enabled) return false;
      if (statusFilter === "alert" && !isAlertSource(source)) return false;
      if (statusFilter === "syncing" && !(source.enabled && source.provider_status === "syncing")) {
        return false;
      }
      if (statusFilter === "active" && !(source.enabled && source.provider_status === "active")) {
        return false;
      }
      if (q) {
        const hit = [
          source.name,
          source.site_name ?? "",
          source.site_url ?? "",
          source.skill ?? "",
          source.group_name ?? "",
          getSourceTypeMeta(source).label,
        ]
          .join(" ")
          .toLowerCase()
          .includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [groupFilter, providerFilter, search, sources, statusFilter]);

  if (!target.tenantId || target.uninitializedPersonalHint) {
    return (
      <div className={embedded ? "admin-sources-embedded-box" : "card"}>
        <div className="admin-sources-empty">
          <SourcesIcon width={24} height={24} style={{ opacity: 0.55 }} />
          <strong>该用户的个人工作空间尚未初始化</strong>
          <span>
            该账号为预置账号，用户首次登录后将自动创建「{target.workspaceName}」，目前暂无订阅源数据。
          </span>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className={embedded ? "admin-sources-embedded-box" : "card"}>
        <div className="admin-sources-ws-bar">
          <div className="admin-sources-ws-meta">
            <span
              className={`badge ${target.workspaceType === "team" ? "badge-indigo" : "badge-neutral"}`}
            >
              {target.workspaceType === "team" ? (
                <>
                  <BuildingIcon width={12} height={12} />
                  <span>团队空间</span>
                </>
              ) : (
                <span>个人空间</span>
              )}
            </span>
            <strong style={{ color: "var(--ink)", fontSize: 14.5 }}>{target.workspaceName}</strong>
            {target.disabled && <span className="badge badge-crimson">空间已停用</span>}
            <span className="badge badge-neutral" style={{ fontSize: 11.5 }}>
              只读查看
            </span>
            {target.ownerLabel && (
              <span style={{ fontSize: 12.5, color: "var(--ink-3)" }}>{target.ownerLabel}</span>
            )}
          </div>

          <div className="admin-sources-ws-actions">
            <span className="sources-toolbar-count">
              <strong className="num" style={{ color: "var(--ink)" }}>{sources.length}</strong> 个来源（
              <span className="num">{enabledCount}</span> 启用） ·{" "}
              <strong className="num" style={{ color: "var(--ink)" }}>{totalDocuments}</strong> 篇文章
              {alertCount > 0 && (
                <>
                  {" "}
                  ·{" "}
                  <button
                    type="button"
                    className="admin-inline-alert-link num"
                    onClick={() => setStatusFilter((curr) => (curr === "alert" ? "all" : "alert"))}
                  >
                    {alertCount} 异常/限流
                  </button>
                </>
              )}
            </span>
            {totalDocuments > 0 && (
              <button
                type="button"
                className="btn btn-soft btn-sm"
                onClick={() => setArticlesContext({ source: null })}
              >
                <ArticlesIcon width={13} height={13} />
                <span>全部文章</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={loading || refreshing}
              onClick={() => void handleRefresh()}
            >
              <SyncIcon className={refreshing ? "spin" : ""} width={13} height={13} />
              <span>刷新</span>
            </button>
          </div>
        </div>

        {(groups.length > 0 || ungroupedCount > 0) && (
          <div className="admin-sources-groups-bar">
            <div className="pill-row">
              <button
                type="button"
                className={`filter-pill ${groupFilter === "all" ? "active" : ""}`}
                onClick={() => setGroupFilter("all")}
              >
                <span>全部来源</span>
                <b className="num">{sources.length}</b>
              </button>
              {groups.map((group) => (
                <button
                  key={group.id}
                  type="button"
                  className={`filter-pill ${groupFilter === group.id ? "active" : ""}`}
                  onClick={() => setGroupFilter(group.id)}
                >
                  <i style={{ background: group.color }} />
                  <span>{group.name}</span>
                  <b className="num">{group.source_count}</b>
                </button>
              ))}
              {ungroupedCount > 0 && (
                <button
                  type="button"
                  className={`filter-pill ${groupFilter === "ungrouped" ? "active" : ""}`}
                  onClick={() => setGroupFilter("ungrouped")}
                >
                  <i style={{ background: "#95a39e" }} />
                  <span>未分组</span>
                  <b className="num">{ungroupedCount}</b>
                </button>
              )}
            </div>
          </div>
        )}

        <div className="toolbar-row admin-sources-filter-row">
          <div className="search-input-wrap" style={{ flex: "1 1 200px", minWidth: 0 }}>
            <SearchIcon />
            <input
              className="input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索来源名称、网址、分组或技能…"
            />
          </div>
          <div className="admin-token-overview-filters">
            <select
              className="inline-select"
              aria-label="按来源类型筛选"
              value={providerFilter}
              onChange={(event) =>
                setProviderFilter(event.target.value as "all" | "mp2rss" | "mcp" | "manual")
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
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(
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
          </div>
        </div>

        <div className="data-table-wrap">
          {loading ? (
            <div style={{ padding: 18 }}>
              <div className="skeleton-box" style={{ height: 150 }} />
            </div>
          ) : filteredSources.length > 0 ? (
            <table
              className={`modern-table admin-sources-table ${
                embedded ? "admin-sources-table-compact" : "admin-sources-table-workspace"
              }`}
            >
              <thead>
                <tr>
                  <th className="col-source">来源名称</th>
                  {!embedded && <th className="col-group">研究分组</th>}
                  <th className="col-docs">收录文章</th>
                  <th className="col-sync">最近同步</th>
                  <th className="col-status">运行状态</th>
                  <th className="col-actions" style={{ textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredSources.map((source) => {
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
                                  title="等待数字员工首次同步探查并生成站点技能"
                                >
                                  待探查
                                </span>
                              )}
                            </div>
                            {((isMcp && source.site_url) || embedded) && (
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
                                {embedded && (
                                  source.group_name ? (
                                    <span className="admin-group-inline">
                                      <i style={{ background: source.group_color || "#16a085" }} />
                                      <span>{source.group_name}</span>
                                    </span>
                                  ) : (
                                    <span className="admin-group-inline muted">未分组</span>
                                  )
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      {!embedded && (
                        <td className="col-group">
                          {source.group_name ? (
                            <span className="admin-group-chip" title={source.group_name}>
                              <i style={{ background: source.group_color || "#16a085" }} />
                              <span>{source.group_name}</span>
                            </span>
                          ) : (
                            <span style={{ color: "var(--ink-4)", fontSize: 12.5 }}>未分组</span>
                          )}
                        </td>
                      )}

                      <td className="col-docs" style={{ whiteSpace: "nowrap" }}>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm num"
                          style={{ padding: "0 6px", color: "var(--primary)" }}
                          onClick={() => setArticlesContext({ source })}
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
                            onClick={() => setArticlesContext({ source })}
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
                {sources.length === 0 ? "该工作空间尚未添加任何订阅源" : "没有符合筛选条件的订阅源"}
              </strong>
              <span>
                {sources.length === 0
                  ? "用户在该空间添加公众号、行业网站或手动导入文章后，数据将展示在此处。"
                  : "请尝试调整关键词、研究分组、来源类型或状态筛选。"}
              </span>
            </div>
          )}
        </div>
      </div>

      {infoSource && (
        <AdminSourceInfoDrawer
          source={infoSource}
          onClose={() => setInfoSource(null)}
          onOpenArticles={(item) => setArticlesContext({ source: item })}
        />
      )}

      {syncDetailSource && (
        <AdminSourceSyncDetailModal
          source={syncDetailSource}
          onClose={() => setSyncDetailSource(null)}
        />
      )}

      {articlesContext && target.tenantId && (
        <AdminSourceArticlesDrawer
          tenantId={target.tenantId}
          workspaceName={target.workspaceName}
          workspaceType={target.workspaceType}
          ownerLabel={target.ownerLabel}
          source={articlesContext.source}
          onClose={() => setArticlesContext(null)}
        />
      )}
    </>
  );
}
