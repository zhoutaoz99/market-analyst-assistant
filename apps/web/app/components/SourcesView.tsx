"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { api, relativeTime } from "../lib/api";
import {
  DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
  formatPollIntervalPhrase,
  GROUP_COLOR_SWATCHES,
  MP2RSS_POLL_INTERVAL_OPTIONS,
  SOURCE_STATUS_META,
} from "../lib/markdown";
import type { Group, Mp2RssConfig, Source } from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import { useConfirm } from "./ui/ConfirmDialog";
import {
  EditIcon,
  PlusIcon,
  SearchIcon,
  SyncIcon,
  TrashIcon,
} from "./ui/Icons";
import { Modal } from "./ui/Modal";
import { useToast } from "./ui/ToastProvider";

interface SyncResult {
  status: "success" | "rate_limited";
  discovered: number;
  created: number;
  updated: number;
  duplicated: number;
  ignored?: number;
  summarized?: number;
  summary_failed?: number;
  message?: string;
}

interface SyncSubscriptionsResult {
  total: number;
  created: number;
  linked: number;
  updated: number;
}

interface CreateMp2RssResult extends Source {
  action?: "created" | "linked" | "updated";
}

interface DeleteSourceResult {
  deleted: true;
  deleted_documents: number;
  provider_deleted: boolean | null;
}

function syncCounts(result: SyncResult) {
  const counts = `新增 ${result.created}，更新 ${result.updated}，去重 ${result.duplicated}`;
  const ignored = result.ignored ? `，保留已删除 ${result.ignored}` : "";
  const summaries = result.summarized ? `，生成摘要 ${result.summarized}` : "";
  const failed = result.summary_failed ? `，摘要失败 ${result.summary_failed}` : "";
  return `${counts}${ignored}${summaries}${failed}`;
}

export function SourcesView({ onOpenTimeline }: { onOpenTimeline?: (sourceId: string) => void }) {
  const { navigate, refreshShell, dataVersion, hasPermission, health, isPlatformAdmin } = useAppShell();
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const canWriteSources = hasPermission("sources:write");

  const [groups, setGroups] = useState<Group[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [globalPollIntervalSec, setGlobalPollIntervalSec] = useState(
    () => health.mp2rssPollIntervalSec || DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
  );

  // Modals
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<Source | null>(null);

  // Add subscription form
  const [articleUrl, setArticleUrl] = useState("");
  const [newSourceGroup, setNewSourceGroup] = useState("");

  // Group manager form
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupColor, setNewGroupColor] = useState(GROUP_COLOR_SWATCHES[0]);
  const [editingGroupId, setEditingGroupId] = useState("");
  const [editingGroupName, setEditingGroupName] = useState("");
  const [editingGroupColor, setEditingGroupColor] = useState(GROUP_COLOR_SWATCHES[0]);

  const load = useCallback(async () => {
    try {
      const [nextGroups, nextSources] = await Promise.all([
        api<Group[]>("/v1/groups"),
        api<Source[]>("/v1/sources"),
      ]);
      setGroups(nextGroups);
      setSources(nextSources);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  useEffect(() => {
    if (health.loaded && health.mp2rssPollIntervalSec > 0) {
      setGlobalPollIntervalSec(health.mp2rssPollIntervalSec);
    }
  }, [health.loaded, health.mp2rssPollIntervalSec]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!sources.some((source) => source.provider_status === "syncing")) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load, sources]);

  const filteredSources = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sources.filter((source) => {
      if (groupFilter === "ungrouped" && source.group_id) return false;
      if (groupFilter !== "all" && groupFilter !== "ungrouped" && source.group_id !== groupFilter) return false;
      if (q && !source.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [groupFilter, search, sources]);

  const ungroupedCount = useMemo(() => sources.filter((s) => !s.group_id).length, [sources]);

  async function addMp2RssSource(event: FormEvent) {
    event.preventDefault();
    if (!articleUrl.trim()) return;
    setBusy("add-mp2rss");
    try {
      const created = await api<CreateMp2RssResult>("/v1/sources/mp2rss", {
        method: "POST",
        body: JSON.stringify({
          articleUrl: articleUrl.trim(),
          groupId: newSourceGroup || undefined,
        }),
      });
      setArticleUrl("");
      setAddModalOpen(false);
      const note =
        created.action === "linked"
          ? `已将现有来源「${created.name}」绑定至 Mp2RSS 订阅`
          : `已登记订阅「${created.name}」，后续新文将自动同步`;
      toast(note);
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function syncRemoteSubscriptions() {
    setBusy("sync-subscriptions");
    try {
      const result = await api<SyncSubscriptionsResult>("/v1/sources/mp2rss/sync-subscriptions", {
        method: "POST",
        body: JSON.stringify({
          groupId: groupFilter !== "all" && groupFilter !== "ungrouped" ? groupFilter : undefined,
        }),
      });
      toast(
        result.total
          ? `已同步 ${result.total} 个公众号订阅：新增 ${result.created}，关联 ${result.linked}，更新 ${result.updated}`
          : "当前 Mp2RSS 账户暂无已订阅的公众号",
      );
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function updateGlobalPollInterval(nextSec: number) {
    if (!isPlatformAdmin || nextSec === globalPollIntervalSec) return;
    const prevSec = globalPollIntervalSec;
    setGlobalPollIntervalSec(nextSec);
    setBusy("poll-interval");
    try {
      const updated = await api<Mp2RssConfig>("/v1/settings/mp2rss/poll-interval", {
        method: "PATCH",
        body: JSON.stringify({ pollIntervalSec: nextSec }),
      });
      const effectiveSec = updated.pollIntervalSec || nextSec;
      setGlobalPollIntervalSec(effectiveSec);
      toast(`已将全部公众号自动同步频率调整为「${formatPollIntervalPhrase(effectiveSec)}」`);
      await load();
      refreshShell();
    } catch (error) {
      setGlobalPollIntervalSec(prevSec);
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function patchSource(source: Source, body: Record<string, unknown>, successMsg?: string) {
    try {
      await api(`/v1/sources/${source.id}`, { method: "PATCH", body: JSON.stringify(body) });
      await load();
      refreshShell();
      if (successMsg) toast(successMsg);
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function deleteSource(source: Source) {
    const isMp2Rss = source.provider === "mp2rss";
    const remoteNote = isMp2Rss ? "将同时在 Mp2RSS 取消订阅" : "";
    const articleWarning = source.document_count ? `永久删除其下 ${source.document_count} 篇本地文章` : "";
    const detail = [remoteNote, articleWarning].filter(Boolean).join("，并");

    const ok = await confirm({
      title: `删除${isMp2Rss ? "公众号" : "来源"}「${source.name}」`,
      description: `确定删除「${source.name}」吗？${detail ? `${detail}，此操作无法撤销。` : "此操作无法撤销。"}`,
      danger: true,
    });
    if (!ok) return;

    setBusy(`${source.id}:delete`);
    try {
      const result = await api<DeleteSourceResult>(`/v1/sources/${source.id}`, { method: "DELETE" });
      const deletedParts = [
        result.provider_deleted ? "已在 Mp2RSS 取消订阅" : "",
        result.deleted_documents ? `删除 ${result.deleted_documents} 篇文章` : "",
      ]
        .filter(Boolean)
        .join("，");
      toast(`已删除「${source.name}」${deletedParts ? `（${deletedParts}）` : ""}`, "warn");
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function syncSource(source: Source) {
    setBusy(`${source.id}:latest`);
    setSources((current) =>
      current.map((item) =>
        item.id === source.id ? { ...item, provider_status: "syncing", last_error: undefined } : item,
      ),
    );
    try {
      const result = await api<SyncResult>(`/v1/sources/${source.id}/sync`, { method: "POST" });
      if (!result.discovered) {
        toast(`「${source.name}」已是最新，暂未发现新文章`);
      } else {
        const counts = syncCounts(result);
        toast(
          result.status === "rate_limited"
            ? `「${source.name}」已同步（${counts}），但触发了接口限流`
            : `「${source.name}」同步完成：${counts}`,
          result.status === "rate_limited" ? "warn" : "ok",
        );
      }
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
      await load();
      refreshShell();
    }
  }

  async function syncHistory(source: Source, range: "week" | "month") {
    setHistoryTarget(null);
    setBusy(`${source.id}:history`);
    setSources((current) =>
      current.map((item) =>
        item.id === source.id ? { ...item, provider_status: "syncing", last_error: undefined } : item,
      ),
    );
    try {
      const result = await api<SyncResult>(`/v1/sources/${source.id}/history-sync`, {
        method: "POST",
        body: JSON.stringify({ range }),
      });
      const label = range === "week" ? "近 7 天" : "近 30 天";
      toast(
        result.discovered
          ? `「${source.name}」${label}回补完成：${syncCounts(result)}`
          : `「${source.name}」${label}内暂无可同步的历史文章`,
      );
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
      await load();
      refreshShell();
    }
  }

  async function handleCreateGroup(event: FormEvent) {
    event.preventDefault();
    if (!newGroupName.trim()) return;
    setBusy("create-group");
    try {
      await api("/v1/groups", {
        method: "POST",
        body: JSON.stringify({ name: newGroupName.trim(), color: newGroupColor }),
      });
      setNewGroupName("");
      toast("研究分组已创建");
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleSaveGroupEdit(groupId: string) {
    if (!editingGroupName.trim()) return;
    setBusy(`edit-group:${groupId}`);
    try {
      await api(`/v1/groups/${groupId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: editingGroupName.trim(), color: editingGroupColor }),
      });
      setEditingGroupId("");
      toast("分组设置已更新");
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleDeleteGroup(group: Group) {
    const ok = await confirm({
      title: `删除分组「${group.name}」`,
      description: `删除分组不会删除其下的公众号与文章，归属该分组的 ${group.source_count} 个公众号将转为「未分组」。`,
      danger: true,
      confirmLabel: "确认删除分组",
    });
    if (!ok) return;

    setBusy(`del-group:${group.id}`);
    try {
      await api(`/v1/groups/${group.id}`, { method: "DELETE" });
      if (groupFilter === group.id) setGroupFilter("all");
      toast(`已删除分组「${group.name}」`, "warn");
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  const enabledMp2RssCount = sources.filter((item) => item.provider === "mp2rss" && item.enabled).length;
  const hasCustomGlobalInterval = !MP2RSS_POLL_INTERVAL_OPTIONS.some(
    (option) => option.value === globalPollIntervalSec,
  );

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <h2>公众号订阅管理</h2>
          <p>通过 Mp2RSS 自动同步结构化正文，支持按研究主题分组过滤、改色治理与单独历史回补。</p>
        </div>
        {canWriteSources && (
          <div className="page-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={Boolean(busy)}
              onClick={() => void syncRemoteSubscriptions()}
            >
              <SyncIcon className={busy === "sync-subscriptions" ? "spin" : ""} />
              <span>{busy === "sync-subscriptions" ? "同步中…" : "同步远端订阅"}</span>
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setAddModalOpen(true)}>
              <PlusIcon />
              <span>添加公众号订阅</span>
            </button>
          </div>
        )}
      </div>

      <div className="group-filter-bar">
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

        {canWriteSources && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setGroupModalOpen(true)}>
            <EditIcon />
            <span>管理分组</span>
          </button>
        )}
      </div>

      <section className="card">
        <div className="toolbar-row">
          <div className="search-input-wrap">
            <SearchIcon />
            <input
              className="input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索公众号名称…"
            />
          </div>
          <div className="sources-toolbar-meta">
            <div className="sources-global-sync">
              <label htmlFor="global-sync-interval">全局同步频率</label>
              {isPlatformAdmin ? (
                <select
                  id="global-sync-interval"
                  className="inline-select"
                  aria-label="全局同步频率"
                  disabled={busy === "poll-interval"}
                  value={globalPollIntervalSec}
                  onChange={(event) => void updateGlobalPollInterval(Number(event.target.value))}
                >
                  {hasCustomGlobalInterval && (
                    <option value={globalPollIntervalSec}>
                      {formatPollIntervalPhrase(globalPollIntervalSec)}
                    </option>
                  )}
                  {MP2RSS_POLL_INTERVAL_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="badge badge-neutral" title="由平台超级管理员统一设置">
                  {formatPollIntervalPhrase(globalPollIntervalSec)}
                </span>
              )}
            </div>
            <span className="sources-toolbar-divider" aria-hidden="true" />
            <span className="sources-toolbar-count">
              共 <strong className="num" style={{ color: "var(--ink)" }}>{filteredSources.length}</strong> 个来源 ·{" "}
              <span className="num">{enabledMp2RssCount}</span> 个自动同步启用
            </span>
          </div>
        </div>

        <div className="data-table-wrap">
          {loading ? (
            <div style={{ padding: 20 }}>
              <div className="skeleton-box" style={{ height: 180 }} />
            </div>
          ) : filteredSources.length > 0 ? (
            <table className="modern-table">
              <thead>
                <tr>
                  <th>公众号</th>
                  <th>研究分组</th>
                  <th>收录文章</th>
                  <th>最近同步</th>
                  <th>运行状态</th>
                  <th style={{ textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredSources.map((source) => {
                  const isMp2Rss = source.provider === "mp2rss";
                  const syncingHere = busy.startsWith(`${source.id}:`);
                  const isSyncing = syncingHere || source.provider_status === "syncing";
                  const nextPollAt = source.next_poll_at ? new Date(source.next_poll_at).getTime() : 0;
                  const coolingDown = source.provider_status === "rate_limited" && nextPollAt > now;
                  const meta = !source.enabled
                    ? { label: "已暂停", tone: "neutral" as const }
                    : SOURCE_STATUS_META[source.provider_status] ?? {
                        label: source.provider_status,
                        tone: "amber" as const,
                      };
                  const avatarColor = source.group_color || (isMp2Rss ? "#0f6e5d" : "#879691");

                  return (
                    <tr key={source.id}>
                      <td>
                        <div className="source-identity">
                          <span className="source-avatar" style={{ background: avatarColor }}>
                            {source.name.slice(0, 1)}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                              <strong style={{ color: "var(--ink)" }}>{source.name}</strong>
                              <span
                                className={`badge ${isMp2Rss ? "badge-emerald" : "badge-neutral"}`}
                                style={{ padding: "0 7px", fontSize: 11.5 }}
                              >
                                {isMp2Rss ? "Mp2RSS" : "手动"}
                              </span>
                            </div>
                            {source.last_error && (
                              <small style={{ display: "block", color: "var(--amber)", fontSize: 12, marginTop: 2 }}>
                                {source.last_error}
                              </small>
                            )}
                          </div>
                        </div>
                      </td>

                      <td>
                        <select
                          className="inline-select"
                          aria-label={`${source.name} 分组`}
                          disabled={!canWriteSources}
                          value={source.group_id ?? ""}
                          onChange={(event) => {
                            const nextGroupId = event.target.value || null;
                            const nextGroupName = groups.find((g) => g.id === nextGroupId)?.name ?? "未分组";
                            void patchSource(
                              source,
                              { groupId: nextGroupId },
                              `已将「${source.name}」移至「${nextGroupName}」`,
                            );
                          }}
                        >
                          <option value="">未分组</option>
                          {groups.map((group) => (
                            <option key={group.id} value={group.id}>
                              {group.name}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm num"
                          style={{ padding: "0 6px", color: "var(--primary)" }}
                          onClick={() => navigate("articles", { source: source.id })}
                        >
                          {source.document_count} 篇
                        </button>
                      </td>

                      <td style={{ color: "var(--ink-2)", whiteSpace: "nowrap" }}>
                        {isMp2Rss ? relativeTime(source.last_success_at) : "手动导入"}
                      </td>

                      <td>
                        <button
                          type="button"
                          style={{ border: 0, background: "transparent", padding: 0 }}
                          disabled={!isMp2Rss || !canWriteSources || Boolean(busy)}
                          title={
                            !canWriteSources
                              ? "当前无修改订阅状态权限"
                              : isMp2Rss
                                ? source.enabled
                                  ? "点击暂停自动同步"
                                  : "点击恢复自动同步"
                                : "手动导入来源"
                          }
                          onClick={() =>
                            isMp2Rss &&
                            canWriteSources &&
                            void patchSource(
                              source,
                              { enabled: !source.enabled },
                              source.enabled ? `已暂停「${source.name}」自动同步` : `已恢复「${source.name}」自动同步`,
                            )
                          }
                        >
                          <span className={`badge badge-${meta.tone}`}>
                            {meta.tone !== "neutral" && <i className="badge-dot" />}
                            {meta.label}
                          </span>
                        </button>
                      </td>

                      <td>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>
                          {isMp2Rss && canWriteSources && (
                            <>
                              <button
                                type="button"
                                className="btn btn-soft btn-sm"
                                disabled={Boolean(busy) || coolingDown || isSyncing}
                                onClick={() => void syncSource(source)}
                              >
                                {isSyncing ? "同步中" : coolingDown ? "冷却中" : "同步"}
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                disabled={Boolean(busy) || coolingDown || isSyncing}
                                onClick={() => setHistoryTarget(source)}
                              >
                                回补
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => onOpenTimeline?.(source.id)}
                          >
                            时间线
                          </button>
                          {canWriteSources && (
                            <button
                              type="button"
                              className="icon-btn danger"
                              disabled={Boolean(busy)}
                              title="移除公众号"
                              aria-label={`移除 ${source.name}`}
                              onClick={() => void deleteSource(source)}
                            >
                              <TrashIcon />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div style={{ padding: "48px 24px", textAlign: "center", color: "var(--ink-3)" }}>
              <strong style={{ display: "block", fontSize: 15, color: "var(--ink)", marginBottom: 6 }}>
                {sources.length ? "当前筛选条件下暂无公众号" : "还没有已订阅的公众号"}
              </strong>
              <span>
                {sources.length
                  ? "尝试切换顶部分组或清空搜索关键词。"
                  : "请先在「系统配置」填入 Mp2RSS Feed 密钥，然后点击右上角「添加公众号订阅」或「同步远端订阅」。"}
              </span>
            </div>
          )}
        </div>
      </section>

      {/* Add Subscription Modal */}
      {addModalOpen && (
        <Modal
          title="添加公众号订阅"
          onClose={() => setAddModalOpen(false)}
          footer={(
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setAddModalOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                form="add-mp2rss-form"
                className="btn btn-primary"
                disabled={busy === "add-mp2rss"}
              >
                {busy === "add-mp2rss" ? "登记中…" : "确认添加订阅"}
              </button>
            </>
          )}
        >
          <form
            id="add-mp2rss-form"
            onSubmit={(event) => void addMp2RssSource(event)}
            style={{ display: "flex", flexDirection: "column", gap: 14 }}
          >
            <div>
              <label className="field-label" htmlFor="add-source-url">
                任意一篇该公众号的文章链接
              </label>
              <input
                id="add-source-url"
                className="input"
                type="url"
                required
                autoFocus
                disabled={busy === "add-mp2rss"}
                value={articleUrl}
                onChange={(event) => setArticleUrl(event.target.value)}
                placeholder="https://mp.weixin.qq.com/s/..."
              />
              <small className="field-hint">
                系统将调用 Mp2RSS 识别并登记整号订阅（不抓取该示例文章）。Mp2RSS 首次订阅仅收录后续新文章，通常发文后 2–3 小时内可同步；历史文章可前往「文章资料库」点击「批量导入文章」补录。
              </small>
            </div>

            <div>
              <label className="field-label" htmlFor="add-source-group">归入研究分组</label>
              <select
                id="add-source-group"
                className="select"
                value={newSourceGroup}
                onChange={(event) => setNewSourceGroup(event.target.value)}
              >
                <option value="">未分组</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
              <small className="field-hint">
                新订阅将按当前全局同步频率（{formatPollIntervalPhrase(globalPollIntervalSec)}）自动检查更新。
              </small>
            </div>
          </form>
        </Modal>
      )}

      {/* Group Manager Modal */}
      {groupModalOpen && (
        <Modal
          title="管理研究分组"
          onClose={() => {
            setGroupModalOpen(false);
            setEditingGroupId("");
          }}
          footer={(
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setGroupModalOpen(false);
                setEditingGroupId("");
              }}
            >
              完成
            </button>
          )}
        >
          <form onSubmit={(event) => void handleCreateGroup(event)} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                className="input"
                value={newGroupName}
                onChange={(event) => setNewGroupName(event.target.value)}
                placeholder="输入新研究分组名称，例如：半导体产业链…"
              />
              <button type="submit" className="btn btn-primary" disabled={busy === "create-group" || !newGroupName.trim()}>
                创建
              </button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 12.5, color: "var(--ink-3)" }}>分组色标：</span>
              <div className="color-swatches">
                {GROUP_COLOR_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    className={`color-swatch ${newGroupColor === hex ? "selected" : ""}`}
                    style={{ background: hex }}
                    aria-label={`选择颜色 ${hex}`}
                    onClick={() => setNewGroupColor(hex)}
                  />
                ))}
              </div>
            </div>
          </form>

          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
            {groups.map((group) => (
              <div
                key={group.id}
                style={{
                  padding: "10px 12px",
                  border: "1px solid var(--border)",
                  borderRadius: 9,
                  background: "var(--surface-subtle)",
                }}
              >
                {editingGroupId === group.id ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "flex", gap: 8 }}>
                      <input
                        className="input"
                        value={editingGroupName}
                        onChange={(event) => setEditingGroupName(event.target.value)}
                        autoFocus
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy === `edit-group:${group.id}`}
                        onClick={() => void handleSaveGroupEdit(group.id)}
                      >
                        保存
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setEditingGroupId("")}
                      >
                        取消
                      </button>
                    </div>
                    <div className="color-swatches">
                      {GROUP_COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          className={`color-swatch ${editingGroupColor === hex ? "selected" : ""}`}
                          style={{ background: hex }}
                          onClick={() => setEditingGroupColor(hex)}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span style={{ width: 12, height: 12, borderRadius: "50%", background: group.color }} />
                      <strong>{group.name}</strong>
                      <span className="badge badge-neutral num">{group.source_count} 个号</span>
                    </div>
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setEditingGroupId(group.id);
                          setEditingGroupName(group.name);
                          setEditingGroupColor(group.color || GROUP_COLOR_SWATCHES[0]);
                        }}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-ghost btn-sm"
                        disabled={Boolean(busy)}
                        onClick={() => void handleDeleteGroup(group)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
            {!groups.length && (
              <div style={{ textAlign: "center", padding: "16px 0", fontSize: 13, color: "var(--ink-3)" }}>
                暂未创建分组
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* History Backfill Modal */}
      {historyTarget && (
        <Modal
          title={`历史文章回补 · ${historyTarget.name}`}
          onClose={() => setHistoryTarget(null)}
        >
          <p style={{ margin: 0, color: "var(--ink-2)", fontSize: 13.5, lineHeight: 1.65 }}>
            选择向 Mp2RSS 拉取的历史时间范围，系统将自动去重入库并补齐缺失的 AI 核心摘要。
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ height: 64, flexDirection: "column", gap: 3 }}
              onClick={() => void syncHistory(historyTarget, "week")}
            >
              <strong>近 7 天</strong>
              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-3)" }}>推荐常规回补</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ height: 64, flexDirection: "column", gap: 3 }}
              onClick={() => void syncHistory(historyTarget, "month")}
            >
              <strong>近 30 天</strong>
              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-3)" }}>深度历史回溯</span>
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
