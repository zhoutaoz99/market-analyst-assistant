"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { api, formatDate } from "../lib/api";
import type { DocumentSummary, Group, Source } from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import { useConfirm } from "./ui/ConfirmDialog";
import {
  PlusIcon,
  SearchIcon,
  SparkleIcon,
  TimelineIcon,
  TrashIcon,
} from "./ui/Icons";
import { useToast } from "./ui/ToastProvider";

type TimeRangeKey = "all" | "24h" | "7d" | "30d";
type SummaryFilterKey = "all" | "ready" | "pending" | "failed";

function computePublishedAfter(range: TimeRangeKey): string | undefined {
  if (range === "all") return undefined;
  const now = Date.now();
  const delta =
    range === "24h"
      ? 24 * 3600 * 1000
      : range === "7d"
        ? 7 * 24 * 3600 * 1000
        : 30 * 24 * 3600 * 1000;
  return new Date(now - delta).toISOString();
}

export function ArticlesView({
  initialGroupId = "",
  initialSourceId = "",
}: {
  initialGroupId?: string;
  initialSourceId?: string;
}) {
  const {
    dataVersion,
    navigate,
    openArticleReader,
    openImportDrawer,
    sendPromptToAgent,
    refreshShell,
    hasPermission,
  } = useAppShell();
  const canImport = hasPermission("documents:import");
  const canDelete = hasPermission("documents:delete");
  const canUseAgent = hasPermission("agent:use");
  const { toast } = useToast();
  const { confirm } = useConfirm();

  const [groups, setGroups] = useState<Group[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [items, setItems] = useState<DocumentSummary[]>([]);
  const [total, setTotal] = useState(0);

  const [searchInput, setSearchInput] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [groupId, setGroupId] = useState(initialGroupId);
  const [sourceId, setSourceId] = useState(initialSourceId);
  const [timeRange, setTimeRange] = useState<TimeRangeKey>("all");
  const [summaryFilter, setSummaryFilter] = useState<SummaryFilterKey>("all");
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState("");
  const [error, setError] = useState("");
  const limit = 20;

  useEffect(() => {
    setGroupId(initialGroupId);
    setSourceId(initialSourceId);
    setOffset(0);
  }, [initialGroupId, initialSourceId]);

  useEffect(() => {
    Promise.all([
      api<Group[]>("/v1/groups").catch(() => []),
      api<Source[]>("/v1/sources").catch(() => []),
    ]).then(([nextGroups, nextSources]) => {
      setGroups(nextGroups);
      setSources(nextSources);
    });
  }, [dataVersion]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (groupId) params.set("group_id", groupId);
    if (sourceId) params.set("source_id", sourceId);
    if (submittedSearch) params.set("search", submittedSearch);
    if (summaryFilter !== "all") params.set("summary_status", summaryFilter);
    const after = computePublishedAfter(timeRange);
    if (after) params.set("published_after", after);

    try {
      const result = await api<{ items: DocumentSummary[]; total: number }>(`/v1/documents?${params}`);
      setItems(result.items);
      setTotal(result.total);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [groupId, offset, sourceId, submittedSearch, summaryFilter, timeRange]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  function handleSearchSubmit(event: FormEvent) {
    event.preventDefault();
    setOffset(0);
    setSubmittedSearch(searchInput.trim());
  }

  function resetFilters() {
    setSearchInput("");
    setSubmittedSearch("");
    setGroupId("");
    setSourceId("");
    setTimeRange("all");
    setSummaryFilter("all");
    setOffset(0);
  }

  async function handleDelete(doc: DocumentSummary) {
    const ok = await confirm({
      title: "删除文章",
      description: `确定永久删除文章《${doc.title}》吗？删除后将记录墓碑避免重复同步，此操作无法撤销。`,
      danger: true,
    });
    if (!ok) return;

    setDeletingId(doc.id);
    try {
      await api(`/v1/documents/${doc.id}`, { method: "DELETE" });
      toast(`已删除文章《${doc.title}》`, "warn");
      refreshShell();
      if (items.length === 1 && offset > 0) {
        setOffset(Math.max(0, offset - limit));
      } else {
        await load();
      }
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setDeletingId("");
    }
  }

  const hasActiveFilter = Boolean(
    submittedSearch || groupId || sourceId || timeRange !== "all" || summaryFilter !== "all",
  );
  const siblingIds = items.map((doc) => doc.id);

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <h2>文章资料库</h2>
            <span className="badge badge-neutral num">当前匹配 {total.toLocaleString("zh-CN")} 篇</span>
          </div>
          <p>支持按关键词、研究分组、单个公众号、时间窗口与 AI 摘要状态多维检索与沉浸阅读。</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={() => navigate("timeline")}>
            <TimelineIcon />
            <span>按时间线浏览</span>
          </button>
          {canImport && (
            <button type="button" className="btn btn-primary" onClick={openImportDrawer}>
              <PlusIcon />
              <span>批量导入文章</span>
            </button>
          )}
        </div>
      </div>

      <form className="card filter-card" onSubmit={handleSearchSubmit}>
        <div className="search-input-wrap">
          <SearchIcon />
          <input
            className="input"
            value={searchInput}
            onChange={(event) => {
              const nextVal = event.target.value;
              setSearchInput(nextVal);
              if (!nextVal.trim() && submittedSearch) {
                setSubmittedSearch("");
                setOffset(0);
              }
            }}
            placeholder="搜索文章标题、正文关键词或公众号…"
          />
        </div>

        <select
          className="select"
          aria-label="按分组筛选"
          value={groupId}
          onChange={(event) => {
            setGroupId(event.target.value);
            setOffset(0);
          }}
        >
          <option value="">全部分组</option>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </select>

        <select
          className="select"
          aria-label="按公众号筛选"
          value={sourceId}
          onChange={(event) => {
            setSourceId(event.target.value);
            setOffset(0);
          }}
        >
          <option value="">全部公众号</option>
          {sources.map((source) => (
            <option key={source.id} value={source.id}>
              {source.name}
            </option>
          ))}
        </select>

        <select
          className="select"
          aria-label="按时间范围筛选"
          value={timeRange}
          onChange={(event) => {
            setTimeRange(event.target.value as TimeRangeKey);
            setOffset(0);
          }}
        >
          <option value="all">全部时间</option>
          <option value="24h">近 24 小时</option>
          <option value="7d">近 7 天</option>
          <option value="30d">近 30 天</option>
        </select>

        <select
          className="select"
          aria-label="按摘要状态筛选"
          value={summaryFilter}
          onChange={(event) => {
            setSummaryFilter(event.target.value as SummaryFilterKey);
            setOffset(0);
          }}
        >
          <option value="all">全部摘要状态</option>
          <option value="ready">AI 摘要已就绪</option>
          <option value="pending">待生成摘要</option>
          <option value="failed">摘要生成失败</option>
        </select>

        <div style={{ display: "flex", gap: 6 }}>
          <button type="submit" className="btn btn-secondary">
            筛选
          </button>
          {hasActiveFilter && (
            <button type="button" className="btn btn-ghost" onClick={resetFilters}>
              重置
            </button>
          )}
        </div>
      </form>

      {error && <div className="inline-alert error">{error}</div>}

      <section className="article-stack">
        {loading ? (
          <div className="skeleton-grid">
            <div className="skeleton-box" />
            <div className="skeleton-box" />
            <div className="skeleton-box" />
          </div>
        ) : items.length > 0 ? (
          items.map((doc) => {
            const color = doc.group_color || "#0f6e5d";
            return (
              <article
                key={doc.id}
                className="article-card-v2"
                onClick={() => openArticleReader(doc.id, siblingIds)}
              >
                <div className="article-stripe" style={{ background: color }} />
                <div className="article-card-body">
                  <div className="article-top-meta">
                    <div className="article-meta-left">
                      <span className="badge" style={{ background: `${color}1a`, color }}>
                        {doc.group_name ?? "未分组"}
                      </span>
                      <strong style={{ color: "var(--ink-2)" }}>{doc.source_name}</strong>
                      {doc.author && doc.author !== doc.source_name && (
                        <>
                          <span>·</span>
                          <span>{doc.author}</span>
                        </>
                      )}
                      <span>·</span>
                      <span className="num">{formatDate(doc.published_at || doc.first_seen_at)}</span>
                    </div>

                    {doc.summary_status === "ready" ? (
                      <span className="badge badge-emerald">
                        AI 摘要{doc.summary_model ? ` · ${doc.summary_model}` : ""}
                      </span>
                    ) : doc.summary_status === "failed" ? (
                      <span className="badge badge-crimson">摘要生成失败</span>
                    ) : (
                      <span className="badge badge-amber">摘要生成队列中</span>
                    )}
                  </div>

                  <h3>{doc.title}</h3>

                  <div className={`ai-summary-strip ${doc.summary_status}`}>
                    <SparkleIcon
                      width={15}
                      height={15}
                      style={{
                        color:
                          doc.summary_status === "ready"
                            ? "var(--primary)"
                            : doc.summary_status === "failed"
                              ? "var(--crimson)"
                              : "var(--amber)",
                        marginTop: 2,
                      }}
                    />
                    <p>
                      {doc.summary ||
                        (doc.summary_status === "failed"
                          ? "AI 摘要暂未生成，重新导入文章或同步该公众号时会自动重试。"
                          : "文章正文与结构化 Markdown 已标准化保存，等待大模型自动生成核心要点摘要。")}
                    </p>
                  </div>

                  <div className="article-card-foot">
                    <span className="num">内容版本 v{doc.content_version}</span>
                    <div className="article-foot-btns">
                      {canUseAgent && (
                        <button
                          type="button"
                          className="btn btn-soft btn-sm"
                          onClick={(event) => {
                            event.stopPropagation();
                            sendPromptToAgent(
                              `请基于文章《${doc.title}》（来源：${doc.source_name}），结合近期同分组入库文章，梳理核心市场信号与后续跟踪重点。`,
                            );
                          }}
                        >
                          <SparkleIcon />
                          <span>交给 AI 分析</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={(event) => {
                          event.stopPropagation();
                          openArticleReader(doc.id, siblingIds);
                        }}
                      >
                        阅读全文
                      </button>
                      {canDelete && (
                        <button
                          type="button"
                          className="icon-btn danger"
                          disabled={deletingId === doc.id}
                          aria-label={`删除文章 ${doc.title}`}
                          title="删除文章"
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleDelete(doc);
                          }}
                        >
                          <TrashIcon />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })
        ) : (
          <div className="empty-state">
            <strong>没有符合条件的文章</strong>
            <p>
              {hasActiveFilter
                ? "尝试放宽关键词或筛选条件，或点击下方按钮重置筛选。"
                : "可点击右上角「批量导入文章」粘贴历史链接，或前往「公众号订阅」同步来源。"}
            </p>
            <div className="empty-actions">
              {hasActiveFilter ? (
                <button type="button" className="btn btn-secondary" onClick={resetFilters}>
                  重置筛选条件
                </button>
              ) : (
                <>
                  <button type="button" className="btn btn-secondary" onClick={() => navigate("sources")}>
                    前往公众号订阅
                  </button>
                  {canImport && (
                    <button type="button" className="btn btn-primary" onClick={openImportDrawer}>
                      批量导入文章
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {total > limit && (
        <div className="pagination-bar">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - limit))}
          >
            ← 上一页
          </button>
          <span className="num">
            {offset + 1}–{Math.min(offset + limit, total)} / {total}
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={offset + limit >= total}
            onClick={() => setOffset(offset + limit)}
          >
            下一页 →
          </button>
        </div>
      )}
    </div>
  );
}
