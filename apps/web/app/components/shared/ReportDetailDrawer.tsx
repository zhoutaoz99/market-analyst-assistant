"use client";

import { useCallback, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, formatDate } from "../../lib/api";
import {
  copyTextToClipboard,
  downloadMarkdownFile,
  REPORT_STATUS_META,
  REPORT_TYPE_BADGE_CLASS,
  REPORT_TYPE_LABELS,
} from "../../lib/markdown";
import type { Report, ReportVersion } from "../../lib/types";
import { useAppShell } from "../layout/AppContext";
import { useConfirm } from "../ui/ConfirmDialog";
import { Drawer } from "../ui/Drawer";
import {
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  SendIcon,
  SparkleIcon,
  TrashIcon,
} from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";
import { SendReportModal } from "./SendReportModal";

interface ReportCanvasProps {
  report: Report;
  embedded?: boolean;
  onUpdated?: (next: Report) => void;
  onDeleted?: (id: string) => void;
  onClose?: () => void;
}

export function ReportCanvas({
  report: initialReport,
  embedded = false,
  onUpdated,
  onDeleted,
  onClose,
}: ReportCanvasProps) {
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const { navigate, hasPermission } = useAppShell();
  const canWriteReports = hasPermission("reports:write");
  const canSendReports = hasPermission("reports:send");
  const canUseAgent = hasPermission("agent:use");

  const [report, setReport] = useState<Report>(initialReport);
  const [versions, setVersions] = useState<ReportVersion[]>([]);
  const [selectedVersion, setSelectedVersion] = useState<number | "current">("current");
  const [editMode, setEditMode] = useState(false);
  const [draftMarkdown, setDraftMarkdown] = useState(initialReport.content_markdown);
  const [draftSummary, setDraftSummary] = useState(initialReport.summary_markdown ?? "");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);

  const loadFull = useCallback(
    async (id: string, notifyIfDone = false) => {
      try {
        const [detail, versionRes] = await Promise.all([
          api<Report>(`/v1/reports/${id}`),
          api<{ items: ReportVersion[] }>(`/v1/reports/${id}/versions`).catch(() => ({ items: [] })),
        ]);
        setReport(detail);
        setDraftMarkdown(detail.content_markdown);
        setDraftSummary(detail.summary_markdown ?? "");
        setVersions(versionRes.items);
        setSelectedVersion("current");
        if (notifyIfDone && detail.status !== "pending") {
          onUpdated?.(detail);
        }
      } catch {
        // Keep initial report view if secondary fetch fails
      }
    },
    [onUpdated],
  );

  useEffect(() => {
    setReport(initialReport);
    setDraftMarkdown(initialReport.content_markdown);
    setDraftSummary(initialReport.summary_markdown ?? "");
    setEditMode(false);
    setSelectedVersion("current");
    void loadFull(initialReport.id);
  }, [initialReport, loadFull]);

  const isPending = report.status === "pending";

  useEffect(() => {
    if (!isPending) return;
    const timer = window.setInterval(() => {
      void loadFull(report.id, true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [isPending, loadFull, report.id]);

  const activeVersionRecord =
    selectedVersion === "current"
      ? null
      : versions.find((item) => item.version === selectedVersion) ?? null;

  const displayedTitle = activeVersionRecord ? activeVersionRecord.title : report.title;
  const displayedMarkdown = activeVersionRecord
    ? activeVersionRecord.content_markdown
    : report.content_markdown;

  const latestVersionNum = versions[0]?.version ?? 1;
  const statusMeta = REPORT_STATUS_META[report.status] ?? {
    label: report.status,
    tone: "neutral" as const,
  };

  async function handleSaveEdit() {
    if (!draftMarkdown.trim()) {
      toast("报告正文不能为空", "warn");
      return;
    }
    setSaving(true);
    try {
      const updated = await api<Report>(`/v1/reports/${report.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          contentMarkdown: draftMarkdown,
          summaryMarkdown: draftSummary,
          editInstruction: "在线手动编辑",
        }),
      });
      setReport(updated);
      setEditMode(false);
      onUpdated?.(updated);
      toast("报告修改已保存为新版本");
      await loadFull(report.id);
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleCopy() {
    try {
      await copyTextToClipboard(displayedMarkdown);
      toast("已复制报告 Markdown 到剪贴板");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }

  async function handleDelete() {
    if (deleting) return;
    const ok = await confirm({
      title: "删除报告",
      description: `确定永久删除报告《${report.title}》吗？报告正文、历史编辑版本及投递记录会一并删除，此操作无法撤销。`,
      danger: true,
    });
    if (!ok) return;

    setDeleting(true);
    try {
      await api(`/v1/reports/${report.id}`, { method: "DELETE" });
      toast(`已删除报告《${report.title}》`, "warn");
      onDeleted?.(report.id);
      onClose?.();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <header className={embedded ? "pane-head" : "reader-head"}>
        <div className="reader-head-left">
          {canWriteReports ? (
            <div className="segmented" style={{ padding: 2 }}>
              <button
                type="button"
                style={{ padding: "4px 10px", fontSize: 12.5 }}
                className={!editMode ? "active" : ""}
                onClick={() => setEditMode(false)}
              >
                阅读
              </button>
              <button
                type="button"
                style={{ padding: "4px 10px", fontSize: 12.5 }}
                className={editMode ? "active" : ""}
                disabled={isPending}
                onClick={() => {
                  setSelectedVersion("current");
                  setDraftMarkdown(report.content_markdown);
                  setDraftSummary(report.summary_markdown ?? "");
                  setEditMode(true);
                }}
              >
                编辑
              </button>
            </div>
          ) : (
            <span className="badge badge-neutral">只读预览</span>
          )}

          {versions.length > 0 ? (
            <select
              className="inline-select"
              aria-label="切换报告历史版本"
              value={selectedVersion === "current" ? "current" : String(selectedVersion)}
              onChange={(event) => {
                const value = event.target.value;
                setEditMode(false);
                setSelectedVersion(value === "current" ? "current" : Number(value));
              }}
            >
              <option value="current">v{latestVersionNum}（当前）</option>
              {versions
                .filter((ver) => ver.version !== latestVersionNum)
                .map((ver) => {
                  const sourceLabel =
                    ver.edit_source === "agent"
                      ? "助手修订"
                      : ver.edit_source === "generated"
                        ? "初始生成"
                        : "手动编辑";
                  return (
                    <option key={ver.id} value={String(ver.version)}>
                      v{ver.version} · {sourceLabel}
                    </option>
                  );
                })}
            </select>
          ) : (
            <span className="badge badge-neutral">v1</span>
          )}
        </div>

        <div className="reader-head-actions">
          {!embedded && canUseAgent && !isPending && (
            <button
              type="button"
              className="btn btn-soft btn-sm"
              onClick={() => {
                onClose?.();
                navigate("agent", { report: report.id });
              }}
            >
              <SparkleIcon />
              <span>在助手中精修</span>
            </button>
          )}
          {!isPending && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleCopy()}>
              <CopyIcon />
              <span>复制</span>
            </button>
          )}
          {!isPending && report.status !== "failed" && canSendReports && (
            <button type="button" className="btn btn-soft btn-sm" onClick={() => setSendOpen(true)}>
              <SendIcon />
              <span>投递</span>
            </button>
          )}
          {!isPending && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                downloadMarkdownFile(displayedTitle, displayedMarkdown);
                toast("已开始下载 Markdown 文件");
              }}
              title="下载 Markdown"
              aria-label="下载 Markdown"
            >
              <DownloadIcon />
            </button>
          )}
          {!embedded && canWriteReports && (
            <button
              type="button"
              className="icon-btn danger"
              disabled={deleting}
              onClick={() => void handleDelete()}
              title="删除报告"
              aria-label="删除报告"
            >
              <TrashIcon />
            </button>
          )}
          {onClose && (
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭报告预览">
              <CloseIcon />
            </button>
          )}
        </div>
      </header>

      <div className="report-canvas-meta">
        <span className={`badge ${REPORT_TYPE_BADGE_CLASS[report.report_type] ?? "badge-neutral"}`}>
          {REPORT_TYPE_LABELS[report.report_type] ?? report.report_type}
        </span>
        {report.prompt_name && (
          <span className="badge badge-emerald">{report.prompt_name}</span>
        )}
        <span className={`badge badge-${statusMeta.tone}`}>
          <i className={`badge-dot ${isPending ? "is-pulsing" : ""}`} />
          {statusMeta.label}
        </span>
        <span className="badge badge-neutral num">{report.document_count} 篇文章</span>
        <span className="badge badge-neutral num">{report.source_count} 个来源</span>
        <span style={{ marginLeft: "auto", fontSize: 12, color: "var(--ink-3)" }}>
          {formatDate(report.updated_at ?? report.created_at)}
        </span>
      </div>

      <div className="report-canvas-body">
        {report.error && (
          <div className="inline-alert error" style={{ marginBottom: 14 }}>
            {report.error}
          </div>
        )}

        {activeVersionRecord && (
          <div className="inline-alert warn" style={{ marginBottom: 14 }}>
            <span>
              正在查看历史版本 v{activeVersionRecord.version}（{formatDate(activeVersionRecord.created_at)}
              {activeVersionRecord.edit_instruction ? ` · ${activeVersionRecord.edit_instruction}` : ""}）
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => setSelectedVersion("current")}
            >
              返回当前版本
            </button>
          </div>
        )}

        {isPending ? (
          <div className="report-pending-box">
            <span className="badge badge-amber">
              <i className="badge-dot is-pulsing" />
              Agent 后台生成中
            </span>
            <strong>正在检索资料库并按方案撰写《{report.title}》</strong>
            <p>
              Agent 正在隔离容器沙箱中查询目标周期文章、阅读关键内容并生成结构化研报。完成后本页面会自动刷新，您也可以先关闭抽屉继续其他操作。
            </p>
          </div>
        ) : editMode ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <label className="field-label" htmlFor="report-edit-summary">
                <span>AI 独立导读（用于企业微信推送卡片与列表预览）</span>
                <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-3)" }}>
                  留空保存将按最新正文自动重新生成
                </span>
              </label>
              <textarea
                id="report-edit-summary"
                className="textarea"
                style={{ minHeight: 108, fontSize: 13 }}
                value={draftSummary}
                onChange={(event) => setDraftSummary(event.target.value)}
                placeholder="1. **核心主题**：完整的一句话结论。（留空保存时自动由 AI 生成）"
              />
            </div>
            <div>
              <label className="field-label" htmlFor="report-edit-md">
                <span>报告正文 Markdown</span>
                <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-3)" }}>
                  首行 # 标题 即为报告标题
                </span>
              </label>
              <textarea
                id="report-edit-md"
                className="textarea"
                style={{ minHeight: 440, fontFamily: "var(--font-mono)", fontSize: 13 }}
                value={draftMarkdown}
                onChange={(event) => setDraftMarkdown(event.target.value)}
              />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditMode(false)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={saving}
                onClick={() => void handleSaveEdit()}
              >
                {saving ? "保存中…" : "保存为新版本"}
              </button>
            </div>
          </div>
        ) : (
          <>
            {!activeVersionRecord && report.summary_markdown?.trim() && (
              <section className="report-summary-card" aria-label="AI 独立导读">
                <div className="report-summary-card-head">
                  <SparkleIcon width={14} height={14} />
                  <span>AI 导读</span>
                  <small>独立元数据 · 推送至企业微信时作为文档导读卡片展示</small>
                </div>
                <div className="report-summary-card-body">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {report.summary_markdown}
                  </ReactMarkdown>
                </div>
              </section>
            )}

            <article className="prose">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
                  img: () => null,
                }}
              >
                {displayedMarkdown || "暂无报告正文。"}
              </ReactMarkdown>
            </article>

            {report.system_prompt?.trim() && (
              <details className="report-prompt-details">
                <summary>
                  <span>本次生成使用的系统提示词</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      void copyTextToClipboard(report.system_prompt ?? "")
                        .then(() => toast("已复制本次系统提示词"))
                        .catch((err: Error) => toast(err.message, "error"));
                    }}
                  >
                    <CopyIcon />
                    <span>复制</span>
                  </button>
                </summary>
                <pre className="prompt-default-preview">{report.system_prompt}</pre>
              </details>
            )}

            {report.deliveries && report.deliveries.length > 0 && (
              <div style={{ marginTop: 28, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: "var(--ink-2)", marginBottom: 10 }}>
                  投递记录（{report.deliveries.length}）
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {report.deliveries.map((d) => (
                    <div
                      key={d.id}
                      style={{
                        padding: "8px 12px",
                        borderRadius: 8,
                        background: "var(--surface-subtle)",
                        border: "1px solid var(--border)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        fontSize: 12.5,
                      }}
                    >
                      <span>
                        <strong>
                          {d.channel === "wecom"
                            ? "企业微信"
                            : d.channel === "email"
                              ? "邮件"
                              : "Webhook"}
                        </strong>
                        {d.recipient ? ` · ${d.recipient}` : ""}
                        {d.error ? ` · ${d.error}` : ""}
                      </span>
                      <span className={`badge ${d.status === "sent" || d.status === "delivered" ? "badge-emerald" : "badge-crimson"}`}>
                        {d.status === "sent" || d.status === "delivered" ? "已送达" : "失败"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {sendOpen && (
        <SendReportModal
          report={report}
          onClose={() => setSendOpen(false)}
          onSent={() => {
            void loadFull(report.id);
            onUpdated?.(report);
          }}
        />
      )}
    </>
  );
}

export function ReportDetailDrawer({
  report,
  onClose,
  onUpdated,
  onDeleted,
}: {
  report: Report;
  onClose: () => void;
  onUpdated?: (next: Report) => void;
  onDeleted?: (id: string) => void;
}) {
  return (
    <Drawer ariaLabel={`报告详情：${report.title}`} onClose={onClose}>
      <ReportCanvas
        report={report}
        onClose={onClose}
        onUpdated={onUpdated}
        onDeleted={onDeleted}
      />
    </Drawer>
  );
}
