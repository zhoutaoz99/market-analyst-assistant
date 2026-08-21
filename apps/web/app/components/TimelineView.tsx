"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, formatDate } from "../lib/api";
import { DocumentSummary, Source, TimelineSource } from "../lib/types";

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
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function dateLabel(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(new Date(value));
}

export function TimelineView({
  initialSourceId,
  onSourceChange,
}: {
  initialSourceId?: string;
  onSourceChange?: (sourceId: string) => void;
}) {
  const [sources, setSources] = useState<Source[]>([]);
  const [sourceId, setSourceId] = useState(initialSourceId ?? "");
  const [timeline, setTimeline] = useState<TimelineResponse | null>(null);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const limit = 20;

  useEffect(() => {
    let active = true;
    api<Source[]>("/v1/sources")
      .then((items) => {
        if (!active) return;
        setSources(items);
      })
      .catch((reason) => { if (active) setError((reason as Error).message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!sources.length) return;
    setSourceId((current) => initialSourceId && sources.some((item) => item.id === initialSourceId)
      ? initialSourceId
      : current && sources.some((item) => item.id === current) ? current : sources[0].id);
  }, [initialSourceId, sources]);

  useEffect(() => {
    if (sourceId && sourceId !== initialSourceId) onSourceChange?.(sourceId);
  }, [initialSourceId, onSourceChange, sourceId]);

  const load = useCallback(async () => {
    if (!sourceId) { setTimeline(null); return; }
    setLoading(true); setError("");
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

  useEffect(() => { void load(); }, [load]);

  const groups = useMemo(() => {
    const next: Array<{ key: string; label: string; items: DocumentSummary[] }> = [];
    for (const document of timeline?.items ?? []) {
      const value = timelineDate(document);
      const key = dateKey(value);
      const latest = next[next.length - 1];
      if (!latest || latest.key !== key) {
        next.push({ key, label: dateLabel(value), items: [document] });
      } else {
        latest.items.push(document);
      }
    }
    return next;
  }, [timeline]);

  function selectSource(nextSourceId: string) {
    setSourceId(nextSourceId);
    setOffset(0);
  }

  return (
    <div className="page-stack">
      <section className="section-intro timeline-intro">
        <div>
          <p className="eyebrow">SOURCE TIMELINE</p>
          <h2>{timeline?.source.name ?? "公众号时间线"}</h2>
          <p>按发布时间倒序查看单个公众号最近文章及大模型生成的简要信息。</p>
        </div>
        {timeline && <div className="count-emblem"><b>{timeline.total}</b><span>篇文章</span></div>}
      </section>

      <section className="panel timeline-source-picker">
        <label htmlFor="timeline-source"><span>选择公众号</span></label>
        <select
          id="timeline-source"
          value={sourceId}
          onChange={(event) => selectSource(event.target.value)}
          disabled={!sources.length}
        >
          {!sources.length && <option value="">暂无公众号</option>}
          {sources.map((source) => (
            <option key={source.id} value={source.id}>{source.name}（{source.document_count}）</option>
          ))}
        </select>
        {timeline?.source.group_name && (
          <span className="timeline-group-badge" style={{ borderColor: timeline.source.group_color }}>
            {timeline.source.group_name}
          </span>
        )}
      </section>

      {error && <div className="notice error">{error}<button onClick={() => setError("")}>×</button></div>}

      {loading ? (
        <div className="timeline-loading"><i /><i /><i /></div>
      ) : groups.length ? (
        <section className="timeline-stream">
          {groups.map((group) => (
            <div className="timeline-day" key={group.key}>
              <div className="timeline-day-label"><span>{group.label}</span><i /></div>
              <div className="timeline-day-items">
                {group.items.map((document) => (
                  <article className="timeline-card" key={document.id}>
                    <i className="timeline-node" />
                    <div className="timeline-card-meta">
                      <time>{formatDate(timelineDate(document))}</time>
                      {document.summary_status === "ready" && (
                        <span className="ai-summary-badge">AI 摘要{document.summary_model ? ` · ${document.summary_model}` : ""}</span>
                      )}
                      {document.summary_status === "pending" && <span className="summary-pending">摘要待生成</span>}
                      {document.summary_status === "failed" && <span className="summary-failed">摘要生成失败</span>}
                    </div>
                    <h3>{document.title}</h3>
                    {document.summary ? (
                      <p>{document.summary}</p>
                    ) : (
                      <p className="timeline-summary-placeholder">
                        {document.summary_status === "failed"
                          ? "大模型暂未生成摘要；重新导入或下次同步时会自动重试。"
                          : "正文已入库，等待大模型生成简要信息。"}
                      </p>
                    )}
                    <div className="timeline-card-foot">
                      <span>{document.author || timeline?.source.name}</span>
                      <a href={document.canonical_url} target="_blank" rel="noreferrer">打开原文 ↗</a>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ))}
        </section>
      ) : (
        <div className="empty-state"><b>这个公众号还没有文章</b><p>可前往公众号管理执行同步，或在文章资料库按 URL 手动导入。</p></div>
      )}

      {timeline && timeline.total > limit && (
        <div className="pagination">
          <button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - limit))}>← 更新文章</button>
          <span>{offset + 1}–{Math.min(offset + limit, timeline.total)} / {timeline.total}</span>
          <button disabled={offset + limit >= timeline.total} onClick={() => setOffset(offset + limit)}>更早文章 →</button>
        </div>
      )}
    </div>
  );
}
