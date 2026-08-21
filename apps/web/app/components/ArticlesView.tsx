"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, formatDate } from "../lib/api";
import { DocumentSummary, Group } from "../lib/types";

interface DocumentDetail extends DocumentSummary {
  content_html?: string;
  content_markdown?: string;
  author?: string;
  content_hash?: string;
}

type ContentMode = "html" | "markdown";

function articleHtmlDocument(contentHtml: string) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; font-src https: data:; media-src https:;">
  <base target="_blank">
  <style>
    * { box-sizing: border-box; }
    html { color: #303b37; background: #fff; }
    body { max-width: 760px; margin: 0 auto; padding: 24px 20px 48px; overflow-wrap: anywhere; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 16px; line-height: 1.8; }
    img { max-width: 100% !important; height: auto !important; }
    table { width: 100%; border-collapse: collapse; }
    td, th { padding: 8px; border: 1px solid #dfe5e2; }
    pre { max-width: 100%; padding: 14px; overflow: auto; background: #f3f6f4; }
    a { color: #167d6b; }
  </style>
</head>
<body>${contentHtml}</body>
</html>`;
}

interface ImportResult {
  outcome: "created" | "updated" | "duplicated";
  fetch_method: "http" | "browser";
  summary_generation: "ready" | "failed" | "stale";
  document: DocumentDetail;
}

interface DeleteDocumentResult {
  deleted: true;
  title: string;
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
  const [contentMode, setContentMode] = useState<ContentMode>("html");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [importUrl, setImportUrl] = useState("");
  const [importing, setImporting] = useState(false);
  const [deletingId, setDeletingId] = useState("");
  const [importNotice, setImportNotice] = useState<{ type: "ok" | "warning" | "error"; text: string } | null>(null);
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

  useEffect(() => {
    if (!selected) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelected(null);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [selected]);

  async function openDocument(id: string) {
    try {
      const document = await api<DocumentDetail>(`/v1/documents/${id}`);
      setSelected(document);
      setContentMode(document.content_html ? "html" : "markdown");
    }
    catch (err) { setError((err as Error).message); }
  }

  function submit(event: FormEvent) {
    event.preventDefault(); setOffset(0); setSubmittedSearch(search.trim());
  }

  async function importArticle(event: FormEvent) {
    event.preventDefault();
    const url = importUrl.trim();
    if (!url) return;
    setImporting(true); setImportNotice(null);
    try {
      const result = await api<ImportResult>("/v1/documents/import", {
        method: "POST",
        body: JSON.stringify({ url }),
      });
      const outcomeLabel = result.outcome === "created"
        ? "已导入"
        : result.outcome === "updated" ? "已更新" : "已存在，无需重复导入";
      const methodLabel = result.fetch_method === "http" ? "直接抓取" : "浏览器回退";
      const summaryLabel = result.document.summary_status === "ready"
        ? `大模型摘要已生成${result.document.summary_model ? `（${result.document.summary_model}）` : ""}`
        : `文章已保存，但大模型摘要生成失败${result.document.summary_error ? `：${result.document.summary_error}` : ""}`;
      setImportNotice({
        type: result.document.summary_status === "failed" || result.outcome === "duplicated" ? "warning" : "ok",
        text: `${outcomeLabel}「${result.document.title}」（${methodLabel}）；${summaryLabel}。`,
      });
      setImportUrl("");
      setSelected(result.document);
      setContentMode(result.document.content_html ? "html" : "markdown");
      await load();
    } catch (err) {
      setImportNotice({ type: "error", text: (err as Error).message });
    } finally {
      setImporting(false);
    }
  }

  async function deleteDocument(document: DocumentSummary) {
    if (!window.confirm(`确定永久删除文章「${document.title}」吗？此操作无法撤销。`)) return;

    setDeletingId(document.id); setError("");
    try {
      const result = await api<DeleteDocumentResult>(`/v1/documents/${document.id}`, { method: "DELETE" });
      const isOnlyItemOnPage = items.length === 1 && items[0].id === document.id;
      setSelected((current) => current?.id === document.id ? null : current);
      setImportNotice({ type: "ok", text: `已删除文章「${result.title}」。` });
      if (isOnlyItemOnPage && offset > 0) {
        setOffset(Math.max(0, offset - limit));
      } else {
        await load();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDeletingId("");
    }
  }

  return (
    <div className="page-stack">
      <section className="section-intro">
        <div><p className="eyebrow">CANONICAL ARTICLE STORE</p><h2>文章资料库</h2><p>这里展示自有数据库中的标准化文章；WeRSS 停机也不影响历史查询。</p></div>
        <div className="count-emblem"><b>{total}</b><span>篇文章</span></div>
      </section>

      <section className="panel article-import-panel">
        <div className="article-import-copy">
          <p className="eyebrow">IMPORT BY URL</p>
          <h3>手动导入公众号文章</h3>
          <p>粘贴公开文章链接，系统会解析并保存正文，同时调用已配置的大模型生成时间线摘要。</p>
        </div>
        <form onSubmit={importArticle}>
          <label htmlFor="wechat-article-url"><span>公众号文章 URL</span></label>
          <div>
            <input
              id="wechat-article-url"
              type="url"
              inputMode="url"
              required
              value={importUrl}
              onChange={(event) => setImportUrl(event.target.value)}
              placeholder="https://mp.weixin.qq.com/s/xxxx"
              aria-describedby="wechat-import-hint"
            />
            <button className="primary" type="submit" disabled={importing}>{importing ? "解析并导入中…" : "导入文章"}</button>
          </div>
          <small id="wechat-import-hint">仅支持公开可访问的 mp.weixin.qq.com 文章；遇到微信验证页时不会尝试绕过限制。</small>
        </form>
      </section>

      {importNotice && <div className={`notice ${importNotice.type}`} aria-live="polite">{importNotice.text}<button onClick={() => setImportNotice(null)}>×</button></div>}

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
              <div className={`article-card-summary ${document.summary_status}`}>
                <span>
                  {document.summary_status === "ready"
                    ? `AI 摘要${document.summary_model ? ` · ${document.summary_model}` : ""}`
                    : document.summary_status === "failed" ? "AI 摘要生成失败" : "AI 摘要待生成"}
                </span>
                <p>{document.summary || (document.summary_status === "failed"
                  ? "重新导入文章或同步该公众号时会自动重试。"
                  : "文章已入库，等待大模型生成简要信息。")}</p>
              </div>
              <div className="article-foot">
                <span>内容版本 v{document.content_version}</span>
                <div className="article-foot-actions">
                  <button
                    className="danger-action"
                    type="button"
                    disabled={deletingId === document.id}
                    aria-label={`删除文章 ${document.title}`}
                    onClick={(event) => { event.stopPropagation(); void deleteDocument(document); }}
                  >{deletingId === document.id ? "删除中…" : "删除"}</button>
                  <button type="button">阅读全文 →</button>
                </div>
              </div>
            </div>
          </article>
        ))}
        {!loading && !items.length && <div className="empty-state"><b>没有符合条件的文章</b><p>可在上方粘贴公众号文章 URL，或前往公众号管理同步来源。</p></div>}
      </section>
      {total > limit && <div className="pagination"><button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - limit))}>← 上一页</button><span>{offset + 1}–{Math.min(offset + limit, total)} / {total}</span><button disabled={offset + limit >= total} onClick={() => setOffset(offset + limit)}>下一页 →</button></div>}

      {selected && createPortal(
        <div className="drawer-layer article-reader-layer">
          <aside
            className={`article-drawer ${contentMode === "html" && selected.content_html ? "html-mode" : "markdown-mode"}`}
            role="dialog"
            aria-modal="true"
            aria-label="文章全文阅读"
          >
            <button className="drawer-close" onClick={() => setSelected(null)}>×</button>
            <div className="article-reader-shell">
              <header className="article-reader-header">
                <div className="article-reader-heading">
                  <p className="eyebrow">{selected.group_name ?? "未分组"} · {selected.source_name}</p>
                  <h2>{selected.title}</h2>
                  <div className="drawer-meta"><span>{formatDate(selected.published_at)}</span><span>v{selected.content_version}</span>{selected.author && <span>{selected.author}</span>}</div>
                </div>
                <div className="article-reader-actions">
                  {selected.content_html && selected.content_markdown && (
                    <div className="content-mode-switch" aria-label="正文显示格式">
                      <button className={contentMode === "html" ? "active" : ""} onClick={() => setContentMode("html")}>原文排版</button>
                      <button className={contentMode === "markdown" ? "active" : ""} onClick={() => setContentMode("markdown")}>Markdown</button>
                    </div>
                  )}
                  <button
                    className="secondary link-button danger-action"
                    type="button"
                    disabled={deletingId === selected.id}
                    onClick={() => void deleteDocument(selected)}
                  >{deletingId === selected.id ? "删除中…" : "删除文章"}</button>
                  <a className="primary link-button" href={selected.canonical_url} target="_blank" rel="noreferrer">打开原文 ↗</a>
                </div>
              </header>
              {selected.summary && (
                <div className="article-summary-banner">
                  <span>AI 摘要{selected.summary_model ? ` · ${selected.summary_model}` : ""}</span>
                  <p>{selected.summary}</p>
                </div>
              )}
              {contentMode === "html" && selected.content_html ? (
                <iframe
                  className="article-html-frame"
                  title={`${selected.title}正文`}
                  sandbox="allow-popups allow-popups-to-escape-sandbox"
                  referrerPolicy="no-referrer"
                  srcDoc={articleHtmlDocument(selected.content_html)}
                />
              ) : selected.content_markdown ? (
                <div className="article-markdown">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
                      img: () => null,
                    }}
                  >{selected.content_markdown}</ReactMarkdown>
                </div>
              ) : <div className="article-markdown">正文尚未获取。</div>}
            </div>
          </aside>
        </div>,
        document.body,
      )}
    </div>
  );
}
