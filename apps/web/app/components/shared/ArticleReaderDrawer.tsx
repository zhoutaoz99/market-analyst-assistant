"use client";

import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, formatDate } from "../../lib/api";
import { articleHtmlDocument, copyTextToClipboard } from "../../lib/markdown";
import type { DocumentDetail } from "../../lib/types";
import { useAppShell } from "../layout/AppContext";
import { useConfirm } from "../ui/ConfirmDialog";
import { Drawer } from "../ui/Drawer";
import {
  CloseIcon,
  CopyIcon,
  ExpandIcon,
  ExternalIcon,
  SparkleIcon,
  TrashIcon,
} from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";

interface ArticleReaderDrawerProps {
  documentId: string;
  siblingIds: string[];
  onSelectDocument: (id: string) => void;
  onClose: () => void;
  onDeleted?: (id: string) => void;
  fetchUrl?: (documentId: string) => string;
  readOnly?: boolean;
  contextBadge?: string;
}

export function ArticleReaderDrawer({
  documentId,
  siblingIds,
  onSelectDocument,
  onClose,
  onDeleted,
  fetchUrl,
  readOnly = false,
  contextBadge,
}: ArticleReaderDrawerProps) {
  const { sendPromptToAgent, bumpDataVersion, refreshShell, hasPermission } = useAppShell();
  const canUseAgent = !readOnly && hasPermission("agent:use");
  const canDelete = !readOnly && hasPermission("documents:delete");
  const { toast } = useToast();
  const { confirm } = useConfirm();

  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"markdown" | "html">("markdown");
  const [serif, setSerif] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const url = fetchUrl ? fetchUrl(documentId) : `/v1/documents/${documentId}`;
    api<DocumentDetail>(url)
      .then((detail) => {
        if (!active) return;
        setDoc(detail);
        setMode(detail.content_markdown ? "markdown" : detail.content_html ? "html" : "markdown");
      })
      .catch((err: Error) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [documentId, fetchUrl]);

  const currentIdx = siblingIds.indexOf(documentId);
  const prevId = currentIdx > 0 ? siblingIds[currentIdx - 1] : null;
  const nextId = currentIdx >= 0 && currentIdx < siblingIds.length - 1 ? siblingIds[currentIdx + 1] : null;

  async function handleCopySummary() {
    if (!doc?.summary) return;
    try {
      await copyTextToClipboard(doc.summary);
      toast("已复制 AI 核心摘要");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }

  function handleSendToAgent() {
    if (!doc) return;
    onClose();
    sendPromptToAgent(
      `请基于文章《${doc.title}》（来源：${doc.source_name}），结合近期同分组入库文章，梳理核心市场信号、产业链影响与后续值得跟踪的指标。`,
    );
  }

  async function handleDelete() {
    if (!doc || deleting) return;
    const ok = await confirm({
      title: "删除文章",
      description: `确定永久删除文章《${doc.title}》吗？删除后将记录墓碑防止自动重复同步，此操作无法撤销。`,
      danger: true,
    });
    if (!ok) return;

    setDeleting(true);
    try {
      await api<{ deleted: true; title: string }>(`/v1/documents/${doc.id}`, { method: "DELETE" });
      toast(`已删除文章《${doc.title}》`, "warn");
      onDeleted?.(doc.id);
      bumpDataVersion();
      refreshShell();
      onClose();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setDeleting(false);
    }
  }

  const groupColor = doc?.group_color || "#0f6e5d";

  return (
    <Drawer
      ariaLabel={doc ? `阅读文章：${doc.title}` : "阅读文章"}
      size={fullscreen ? "fullscreen" : "default"}
      onClose={onClose}
    >
      <header className="reader-head">
        <div className="reader-head-left">
          {contextBadge && (
            <span className="badge badge-indigo" style={{ flexShrink: 0 }}>
              {contextBadge}
            </span>
          )}
          {doc ? (
            <>
              <span
                className="badge"
                style={{ background: `${groupColor}1a`, color: groupColor }}
              >
                {doc.group_name ?? "未分组"}
              </span>
              <strong style={{ fontSize: 13.5, color: "var(--ink-2)", whiteSpace: "nowrap" }}>
                {doc.source_name}
              </strong>
              <span style={{ fontSize: 12.5, color: "var(--ink-3)", whiteSpace: "nowrap" }}>
                · {formatDate(doc.published_at || doc.first_seen_at)} · v{doc.content_version}
              </span>
            </>
          ) : (
            <strong style={{ fontSize: 14, color: "var(--ink-2)" }}>加载文章正文…</strong>
          )}
        </div>

        <div className="reader-head-actions">
          {doc?.content_html && doc?.content_markdown && (
            <div className="segmented" style={{ padding: 2 }} aria-label="正文显示格式">
              <button
                type="button"
                className={mode === "markdown" ? "active" : ""}
                style={{ padding: "3px 10px", fontSize: 12.5 }}
                onClick={() => setMode("markdown")}
              >
                Markdown
              </button>
              <button
                type="button"
                className={mode === "html" ? "active" : ""}
                style={{ padding: "3px 10px", fontSize: 12.5 }}
                onClick={() => setMode("html")}
              >
                原文排版
              </button>
            </div>
          )}

          {mode === "markdown" && doc && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setSerif((v) => !v)}
              title="切换宋体 / 无衬线阅读字体"
            >
              {serif ? "无衬线" : "宋体"}
            </button>
          )}

          {doc && canUseAgent && (
            <button type="button" className="btn btn-soft btn-sm" onClick={handleSendToAgent}>
              <SparkleIcon />
              <span>交给 AI 分析</span>
            </button>
          )}

          {doc && canDelete && (
            <button
              type="button"
              className="icon-btn danger"
              disabled={deleting}
              onClick={() => void handleDelete()}
              title="删除文章"
              aria-label="删除文章"
            >
              <TrashIcon />
            </button>
          )}

          <button
            type="button"
            className="icon-btn"
            onClick={() => setFullscreen((v) => !v)}
            title={fullscreen ? "退出全屏" : "全屏沉浸阅读"}
            aria-label={fullscreen ? "退出全屏" : "全屏沉浸阅读"}
          >
            <ExpandIcon />
          </button>

          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭阅读抽屉">
            <CloseIcon />
          </button>
        </div>
      </header>

      {loading ? (
        <div className="reader-scroll">
          <div className="reader-inner">
            <div className="skeleton-box" style={{ height: 96, marginBottom: 18 }} />
            <div className="skeleton-box" style={{ height: 320 }} />
          </div>
        </div>
      ) : error ? (
        <div className="reader-scroll">
          <div className="reader-inner">
            <div className="inline-alert error">{error}</div>
          </div>
        </div>
      ) : doc ? (
        mode === "html" && doc.content_html ? (
          <div className="reader-html-wrap">
            {doc.summary && (
              <div style={{ padding: "12px 24px", borderBottom: "1px solid var(--border)", background: "#f2faf6" }}>
                <div className="reader-ai-head" style={{ marginBottom: 4 }}>
                  <span className="reader-ai-title">
                    <SparkleIcon width={14} height={14} />
                    <span>AI 核心摘要</span>
                  </span>
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => void handleCopySummary()}>
                    <CopyIcon width={13} height={13} />
                    <span>复制</span>
                  </button>
                </div>
                <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.65, color: "#174339" }}>{doc.summary}</p>
              </div>
            )}
            <iframe
              className="reader-html-frame"
              title={`${doc.title}正文`}
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              referrerPolicy="no-referrer"
              srcDoc={articleHtmlDocument(doc.content_html)}
            />
          </div>
        ) : (
          <div className="reader-scroll">
            <div className="reader-inner">
              {doc.summary && (
                <div className="reader-ai-box">
                  <div className="reader-ai-head">
                    <span className="reader-ai-title">
                      <SparkleIcon width={15} height={15} />
                      <span>AI 核心摘要</span>
                    </span>
                    <button type="button" className="btn btn-ghost btn-xs" onClick={() => void handleCopySummary()}>
                      <CopyIcon width={13} height={13} />
                      <span>复制</span>
                    </button>
                  </div>
                  <p>{doc.summary}</p>
                </div>
              )}

              <article className={`prose ${serif ? "serif" : ""}`}>
                <h1 style={{ marginTop: 0, marginBottom: 10 }}>{doc.title}</h1>
                <div style={{ display: "flex", gap: 10, fontSize: 13, color: "var(--ink-3)", marginBottom: 20 }}>
                  {doc.author && <span>作者：{doc.author}</span>}
                  <span>来源：{doc.source_name}</span>
                  <span>发布：{formatDate(doc.published_at || doc.first_seen_at)}</span>
                </div>
                {doc.content_markdown ? (
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
                      img: () => null,
                    }}
                  >
                    {doc.content_markdown}
                  </ReactMarkdown>
                ) : (
                  <p style={{ color: "var(--ink-3)" }}>正文尚未获取，可点击下方按钮打开原文链接查看。</p>
                )}
              </article>

              <footer className="reader-foot">
                <div style={{ display: "flex", gap: 8 }}>
                  {prevId && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onSelectDocument(prevId)}
                    >
                      ← 上一篇
                    </button>
                  )}
                  {nextId && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onSelectDocument(nextId)}
                    >
                      下一篇 →
                    </button>
                  )}
                </div>

                <a
                  className="btn btn-ghost btn-sm"
                  href={doc.canonical_url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span>
                    {doc.canonical_url.includes("mp.weixin.qq.com") ? "打开微信原文" : "打开原文链接"}
                  </span>
                  <ExternalIcon width={14} height={14} />
                </a>
              </footer>
            </div>
          </div>
        )
      ) : null}
    </Drawer>
  );
}
