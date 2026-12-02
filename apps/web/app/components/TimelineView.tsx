"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, formatDate } from "../lib/api";
import type { DocumentSummary, Source, TimelineSource } from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import { ExternalIcon, SparkleIcon, SyncIcon } from "./ui/Icons";
import { useToast } from "./ui/ToastProvider";

interface TimelineResponse {
  source: TimelineSource;
  items: DocumentSummary[];
  total: number;
  next_cursor: string | null;
}

function timelineDate(document: DocumentSummary) {
  return document.published_at || document.first_seen_at;
}

function dateKey(value: string) {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function daySubLabel(value: string) {
  const target = new Date(value);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfTarget) / (24 * 3600 * 1000));
  const weekday = new Intl.DateTimeFormat("zh-CN", { weekday: "short" }).format(target);
  if (diffDays === 0) return `今天 · ${weekday}`;
  if (diffDays === 1) return `昨天 · ${weekday}`;
  if (diffDays === 2) return `前天 · ${weekday}`;
  return weekday;
}

function timeOnly(value: string) {
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

export function TimelineView({
  initialSourceId,
  onSourceChange,
}: {
  initialSourceId?: string;
  onSourceChange?: (sourceId: string) => void;
}) {
  const { dataVersion, openArticleReader, sendPromptToAgent, navigate, refreshShell } = useAppShell();
  const { toast } = useToast();

  const [sources, setSources] = useState<Source[]>([]);
  const [sourceId, setSourceId] = useState(initialSourceId ?? "");
  const [timeline, setTimeline] = useState<TimelineResponse | null>(null);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const limit = 20;

  useEffect(() => {
    let active = true;
    api<Source[]>("/v1/sources")
      .then((items) => {
        if (!active) return;
        setSources(items);
      })
      .catch((reason: Error) => {
        if (active) setError(reason.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [dataVersion]);

  useEffect(() => {
    if (!sources.length) return;
    setSourceId((current) =>
      initialSourceId && sources.some((item) => item.id === initialSourceId)
        ? initialSourceId
        : current && sources.some((item) => item.id === current)
          ? current
          : sources[0].id,
    );
  }, [initialSourceId, sources]);

  useEffect(() => {
    if (sourceId && sourceId !== initialSourceId) {
      onSourceChange?.(sourceId);
    }
  }, [initialSourceId, onSourceChange, sourceId]);

  const load = useCallback(async () => {
    if (!sourceId) {
      setTimeline(null);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const result = await api<TimelineResponse>(
        `/v1/sources/${sourceId}/timeline?limit=${limit}&offset=${offset}`,
      );
      setTimeline(result);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setLoading(false);
    }
  }, [offset, sourceId]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const currentSource = useMemo(
    () => sources.find((item) => item.id === sourceId) ?? null,
    [sourceId, sources],
  );

  const dayGroups = useMemo(() => {
    const next: Array<{ key: string; sub: string; items: DocumentSummary[] }> = [];
    for (const doc of timeline?.items ?? []) {
      const raw = timelineDate(doc);
      const key = dateKey(raw);
      const latest = next[next.length - 1];
      if (!latest || latest.key !== key) {
        next.push({ key, sub: daySubLabel(raw), items: [doc] });
      } else {
        latest.items.push(doc);
      }
    }
    return next;
  }, [timeline]);

  const siblingIds = useMemo(() => (timeline?.items ?? []).map((doc) => doc.id), [timeline]);

  function selectSource(nextId: string) {
    setSourceId(nextId);
    setOffset(0);
  }

  async function handleSyncCurrent() {
    if (!currentSource || (currentSource.provider !== "mp2rss" && currentSource.provider !== "mcp") || syncing) return;
    setSyncing(true);
    try {
      const res = await api<{ status?: string; message?: string; discovered: number; created: number; updated: number }>(
        `/v1/sources/${currentSource.id}/sync`,
        { method: "POST" },
      );
      if (res.status === "queued_for_mcp") {
        toast(res.message || `已将「${currentSource.name}」标记为待采集，将在数字员工下次轮询时优先处理`);
      } else {
        toast(
          res.discovered > 0
            ? `「${currentSource.name}」同步完成：新增 ${res.created}，更新 ${res.updated}`
            : `「${currentSource.name}」已是最新，暂未发现新文章`,
        );
      }
      await load();
      refreshShell();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setSyncing(false);
    }
  }

  const groupColor = timeline?.source.group_color || "#0f6e5d";
  const isMcpCurrent = currentSource?.provider === "mcp";
  const canTriggerSync = currentSource?.provider === "mp2rss" || isMcpCurrent;
  const sourceNoun = timeline?.source.platform === "web_site" ? "网站来源" : "公众号";

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <h2>{timeline?.source.name ? `${timeline.source.name} · 观点时间线` : "来源观点时间线"}</h2>
          <p>按发布时间脉络回顾单个来源的历史文章演变，点击卡片即可在当前页直接展开全文阅读。</p>
        </div>
        <div className="page-actions">
          {canTriggerSync && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={syncing}
              onClick={() => void handleSyncCurrent()}
            >
              <SyncIcon className={syncing ? "spin" : ""} />
              <span>
                {syncing
                  ? isMcpCurrent
                    ? "标记中…"
                    : "同步中…"
                  : isMcpCurrent
                    ? "标记立即采集"
                    : "立即同步"}
              </span>
            </button>
          )}
          {timeline?.source.name && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                sendPromptToAgent(
                  `请梳理${sourceNoun}「${timeline.source.name}」最近 14 天入库文章的核心观点演变，并提炼 3 个值得持续跟踪的市场信号。`,
                )
              }
            >
              <SparkleIcon />
              <span>AI 总结近期脉络</span>
            </button>
          )}
        </div>
      </div>

      {sources.length > 0 && (
        <section className="card timeline-picker">
          <div className="pill-row">
            {sources.slice(0, 6).map((source) => (
              <button
                key={source.id}
                type="button"
                className={`filter-pill ${source.id === sourceId ? "active" : ""}`}
                onClick={() => selectSource(source.id)}
              >
                <i style={{ background: source.group_color || "#0f6e5d" }} />
                <span>{source.name}</span>
                <b className="num">{source.document_count}</b>
              </button>
            ))}
            {sources.length > 6 && (
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "var(--ink-3)" }}>
                <span>全部 {sources.length} 个来源：</span>
                <select
                  className="inline-select"
                  aria-label="切换更多来源"
                  value={sourceId}
                  onChange={(event) => selectSource(event.target.value)}
                >
                  {sources.map((source) => (
                    <option key={source.id} value={source.id}>
                      {source.name}（{source.document_count}）
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {timeline?.source.group_name && (
            <span className="badge" style={{ background: `${groupColor}1a`, color: groupColor }}>
              {timeline.source.group_name}
            </span>
          )}
        </section>
      )}

      {error && <div className="inline-alert error">{error}</div>}

      {loading ? (
        <div className="skeleton-grid">
          <div className="skeleton-box" />
          <div className="skeleton-box" />
          <div className="skeleton-box" />
        </div>
      ) : dayGroups.length > 0 ? (
        <section className="timeline-feed">
          {dayGroups.map((group) => (
            <div className="timeline-day-group" key={group.key}>
              <div className="timeline-date-col">
                <strong className="num">{group.key}</strong>
                <small>{group.sub}</small>
              </div>
              <div className="timeline-rail">
                {group.items.map((doc) => (
                  <article
                    key={doc.id}
                    className="timeline-item-card"
                    onClick={() => openArticleReader(doc.id, siblingIds)}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginBottom: 8,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--ink-3)" }}>
                        <strong className="num" style={{ color: "var(--ink-2)" }}>
                          {timeOnly(timelineDate(doc))}
                        </strong>
                        {doc.summary_status === "ready" && (
                          <span className="badge badge-emerald">
                            AI 摘要已就绪{doc.summary_model ? ` · ${doc.summary_model}` : ""}
                          </span>
                        )}
                        {doc.summary_status === "pending" && <span className="badge badge-amber">摘要待生成</span>}
                        {doc.summary_status === "failed" && <span className="badge badge-crimson">摘要生成失败</span>}
                      </div>
                      <span style={{ fontSize: 12.5, color: "var(--primary)", fontWeight: 600 }}>
                        点击阅读全文 →
                      </span>
                    </div>

                    <h3 style={{ margin: "0 0 8px", fontSize: 16, lineHeight: 1.45, color: "var(--ink)" }}>
                      {doc.title}
                    </h3>

                    <p
                      style={{
                        margin: 0,
                        fontSize: 13.5,
                        lineHeight: 1.7,
                        color: doc.summary ? "var(--ink-2)" : "var(--ink-3)",
                      }}
                    >
                      {doc.summary ||
                        (doc.summary_status === "failed"
                          ? "大模型暂未生成摘要；重新导入或下次同步时会自动重试。"
                          : "正文已入库，等待大模型生成核心要点摘要。")}
                    </p>

                    <div
                      style={{
                        marginTop: 12,
                        paddingTop: 10,
                        borderTop: "1px solid var(--surface-muted)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 12.5,
                        color: "var(--ink-3)",
                      }}
                    >
                      <span>
                        作者：{doc.author || timeline?.source.name} · 发布于 {formatDate(timelineDate(doc))}
                      </span>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          type="button"
                          className="btn btn-soft btn-sm"
                          onClick={(event) => {
                            event.stopPropagation();
                            sendPromptToAgent(
                              `请围绕文章《${doc.title}》（来源：${timeline?.source.name ?? doc.source_name}），结合该号近期历史文章分析其核心观点变化。`,
                            );
                          }}
                        >
                          <SparkleIcon />
                          <span>深入分析</span>
                        </button>
                        <a
                          className="btn btn-ghost btn-sm"
                          href={doc.canonical_url}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <span>原文</span>
                          <ExternalIcon width={14} height={14} />
                        </a>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ))}
        </section>
      ) : (
        <div className="empty-state">
          <strong>{sources.length ? "这个公众号还没有文章" : "还没有已管理的公众号"}</strong>
          <p>
            {sources.length
              ? "可点击右上角「立即同步」拉取最新文章，或前往「文章资料库」批量导入历史链接。"
              : "请先前往「公众号订阅」添加订阅或一键同步远端列表。"}
          </p>
          <div className="empty-actions">
            <button type="button" className="btn btn-primary" onClick={() => navigate("sources")}>
              前往公众号订阅
            </button>
          </div>
        </div>
      )}

      {timeline && timeline.total > limit && (
        <div className="pagination-bar">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - limit))}
          >
            ← 更新文章
          </button>
          <span className="num">
            {offset + 1}–{Math.min(offset + limit, timeline.total)} / {timeline.total}
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={offset + limit >= timeline.total}
            onClick={() => setOffset(offset + limit)}
          >
            更早文章 →
          </button>
        </div>
      )}
    </div>
  );
}
