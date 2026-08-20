"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { api, formatDate } from "../lib/api";
import { DocumentSummary, Group } from "../lib/types";

interface DocumentDetail extends DocumentSummary {
  content_text?: string;
  content_markdown?: string;
  author?: string;
  content_hash?: string;
}

export function ArticlesView() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [items, setItems] = useState<DocumentSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [groupId, setGroupId] = useState("");
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<DocumentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const limit = 20;

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (groupId) params.set("group_id", groupId);
    if (submittedSearch) params.set("search", submittedSearch);
    try {
      const result = await api<{ items: DocumentSummary[]; total: number }>(`/v1/documents?${params}`);
      setItems(result.items); setTotal(result.total);
    } catch (err) { setError((err as Error).message); }
    finally { setLoading(false); }
  }, [groupId, offset, submittedSearch]);

  useEffect(() => { api<Group[]>("/v1/groups").then(setGroups).catch(() => undefined); }, []);
  useEffect(() => { void load(); }, [load]);

  async function openDocument(id: string) {
    try { setSelected(await api<DocumentDetail>(`/v1/documents/${id}`)); }
    catch (err) { setError((err as Error).message); }
  }

  function submit(event: FormEvent) {
    event.preventDefault(); setOffset(0); setSubmittedSearch(search.trim());
  }

  return (
    <div className="page-stack">
      <section className="section-intro">
        <div><p className="eyebrow">CANONICAL ARTICLE STORE</p><h2>文章资料库</h2><p>这里展示自有数据库中的标准化文章；WeRSS 停机也不影响历史查询。</p></div>
        <div className="count-emblem"><b>{total}</b><span>篇文章</span></div>
      </section>

      <section className="panel filter-bar">
        <form onSubmit={submit}>
          <label className="search-box"><span>⌕</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索标题、正文或公众号" /></label>
          <select value={groupId} onChange={(event) => { setGroupId(event.target.value); setOffset(0); }}><option value="">全部分组</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select>
          <button className="secondary">筛选</button>
        </form>
      </section>

      {error && <div className="notice error">{error}<button onClick={() => setError("")}>×</button></div>}
      <section className="articles-list">
        {loading ? <div className="loading-grid"><i /><i /><i /></div> : items.map((document) => (
          <article key={document.id} className="article-card" onClick={() => void openDocument(document.id)}>
            <div className="article-accent" style={{ background: document.group_color ?? "#b8c1be" }} />
            <div className="article-main">
              <div className="article-meta"><span>{document.group_name ?? "未分组"}</span><i />{document.source_name}<i />{formatDate(document.published_at)}</div>
              <h3>{document.title}</h3>
              <p>{document.excerpt || "正文尚未补全，下一轮同步会继续尝试。"}</p>
              <div className="article-foot"><span>内容版本 v{document.content_version}</span><button>阅读全文 →</button></div>
            </div>
          </article>
        ))}
        {!loading && !items.length && <div className="empty-state"><b>没有符合条件的文章</b><p>可前往公众号管理手动同步一个来源。</p></div>}
      </section>
      {total > limit && <div className="pagination"><button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - limit))}>← 上一页</button><span>{offset + 1}–{Math.min(offset + limit, total)} / {total}</span><button disabled={offset + limit >= total} onClick={() => setOffset(offset + limit)}>下一页 →</button></div>}

      {selected && (
        <div className="drawer-layer">
          <button className="drawer-backdrop" aria-label="关闭" onClick={() => setSelected(null)} />
          <aside className="article-drawer">
            <button className="drawer-close" onClick={() => setSelected(null)}>×</button>
            <p className="eyebrow">{selected.group_name ?? "未分组"} · {selected.source_name}</p>
            <h2>{selected.title}</h2>
            <div className="drawer-meta"><span>{formatDate(selected.published_at)}</span><span>v{selected.content_version}</span>{selected.author && <span>{selected.author}</span>}</div>
            <div className="article-content">{selected.content_markdown || selected.content_text || "正文尚未获取。"}</div>
            <a className="primary link-button" href={selected.canonical_url} target="_blank" rel="noreferrer">打开原文 ↗</a>
          </aside>
        </div>
      )}
    </div>
  );
}

