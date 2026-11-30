"use client";

import { FormEvent, KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, streamApi } from "../lib/api";
import { copyTextToClipboard } from "../lib/markdown";
import type {
  AgentConversation,
  AgentConversationSummary,
  AgentMessage,
  AgentProcess,
  AgentStreamEvent,
  AgentToolEvent,
  Group,
  Report,
} from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import { ReportCanvas } from "./shared/ReportDetailDrawer";
import { useConfirm } from "./ui/ConfirmDialog";
import {
  CheckIcon,
  CopyIcon,
  EditIcon,
  PlusIcon,
  ReportsIcon,
  SendIcon,
  SparkleIcon,
  SyncIcon,
  TrashIcon,
} from "./ui/Icons";
import { useToast } from "./ui/ToastProvider";

const starterPrompts = [
  "生成今天的市场情报日报，覆盖全部公众号，重点关注公司动态和价格信号",
  "生成本周周报，按行业主题归纳，并列出下周值得跟踪的事项",
  "查询最近 7 天的文章，找出反复出现的市场趋势并形成专题报告",
];

const editPrompts = [
  "压缩核心摘要为 3 条",
  "补充风险与不确定性",
  "转为管理层汇报口径",
];

const HISTORY_DEFAULT_WIDTH = 248;
const HISTORY_MIN_WIDTH = 200;
const HISTORY_MAX_WIDTH = 340;

interface LiveToolStep {
  callId: string;
  name: string;
  label: string;
  input: Record<string, unknown>;
  status: "running" | "done" | "failed";
  summary?: string;
}

interface LiveAgentState {
  content: string;
  reasoning: string;
  thoughts: string[];
  statuses: string[];
  steps: LiveToolStep[];
}

function conversationGroupLabel(iso: string): "今天" | "近 7 天" | "更早" {
  const date = new Date(iso);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = (startToday - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86400000;
  if (diffDays <= 0) return "今天";
  if (diffDays <= 7) return "近 7 天";
  return "更早";
}

function shortConvTime(iso: string): string {
  const label = conversationGroupLabel(iso);
  const date = new Date(iso);
  if (label === "今天") {
    return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(date);
  }
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" }).format(date);
}

export function AgentView({ initialReportId = "" }: { initialReportId?: string }) {
  const { health, pendingAgentPrompt, consumeAgentPrompt, refreshShell } = useAppShell();
  const { toast } = useToast();
  const { confirm } = useConfirm();

  const [groups, setGroups] = useState<Group[]>([]);
  const [conversations, setConversations] = useState<AgentConversationSummary[]>([]);
  const [active, setActive] = useState<AgentConversation | null>(null);
  const [draft, setDraft] = useState("");
  const [scopeGroupId, setScopeGroupId] = useState("");
  const [scopeRange, setScopeRange] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; content: string } | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState("");
  const [live, setLive] = useState<LiveAgentState | null>(null);
  const [previewReport, setPreviewReport] = useState<Report | null>(null);
  const [historyWidth, setHistoryWidth] = useState(HISTORY_DEFAULT_WIDTH);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const messagesEnd = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const stopHistoryResize = useRef<(() => void) | null>(null);
  const copyResetTimeout = useRef<number | null>(null);

  const loadList = useCallback(async () => {
    const result = await api<{ items: AgentConversationSummary[] }>("/v1/agent/conversations");
    setConversations(result.items);
    return result.items;
  }, []);

  useEffect(() => {
    api<Group[]>("/v1/groups").then(setGroups).catch(() => undefined);
  }, []);

  const hasPendingHandoffRef = useRef(Boolean(pendingAgentPrompt));

  useEffect(() => {
    void loadList()
      .then(async (items) => {
        if (items[0] && !hasPendingHandoffRef.current) {
          const detail = await api<AgentConversation>(`/v1/agent/conversations/${items[0].id}`);
          setActive(detail);
          if (!initialReportId && detail.active_report) {
            setPreviewReport(detail.active_report);
          }
        }
      })
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setLoading(false));
  }, [initialReportId, loadList]);

  useEffect(() => {
    if (!initialReportId) return;
    api<Report>(`/v1/reports/${initialReportId}`)
      .then((rep) => setPreviewReport(rep))
      .catch(() => undefined);
  }, [initialReportId]);

  useEffect(() => {
    if (!pendingAgentPrompt) return;
    const text = consumeAgentPrompt();
    if (text) {
      hasPendingHandoffRef.current = true;
      setActive(null);
      setPreviewReport(null);
      setDraft(text);
      window.setTimeout(() => composerRef.current?.focus(), 40);
    }
  }, [consumeAgentPrompt, pendingAgentPrompt]);

  useEffect(() => {
    messagesEnd.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [active?.messages, busy, live?.content.length, live?.reasoning.length, live?.steps.length]);

  useEffect(() => () => stopHistoryResize.current?.(), []);
  useEffect(() => () => {
    if (copyResetTimeout.current !== null) window.clearTimeout(copyResetTimeout.current);
  }, []);

  function beginHistoryResize(event: React.PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    stopHistoryResize.current?.();
    const startX = event.clientX;
    const startWidth = historyWidth;
    const move = (pointerEvent: PointerEvent) => {
      setHistoryWidth(clampHistoryWidth(startWidth + pointerEvent.clientX - startX));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.classList.remove("resizing-agent-history");
      stopHistoryResize.current = null;
    };
    stopHistoryResize.current = stop;
    document.body.classList.add("resizing-agent-history");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  function resizeHistoryWithKeyboard(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    setHistoryWidth((current) => clampHistoryWidth(current + (event.key === "ArrowRight" ? 10 : -10)));
  }

  async function runAgentStream(path: string, init: RequestInit) {
    let completed: AgentConversation | null = null;
    setLive({ content: "", reasoning: "", thoughts: [], statuses: ["正在连接智能报告助手"], steps: [] });
    await streamApi<AgentStreamEvent>(path, init, (streamEvent) => {
      if (streamEvent.type === "status") {
        setLive((current) =>
          current
            ? {
                ...current,
                statuses:
                  current.statuses.at(-1) === streamEvent.message
                    ? current.statuses
                    : [...current.statuses, streamEvent.message].slice(-8),
              }
            : current,
        );
      } else if (streamEvent.type === "assistant_start") {
        setLive((current) => {
          if (!current) return current;
          const thought = distinctText([current.reasoning, current.content]).join("\n\n");
          return {
            ...current,
            content: "",
            reasoning: "",
            thoughts: thought ? [...current.thoughts, thought] : current.thoughts,
          };
        });
      } else if (streamEvent.type === "assistant_delta") {
        setLive((current) => (current ? { ...current, content: current.content + streamEvent.delta } : current));
      } else if (streamEvent.type === "assistant_reasoning_delta") {
        setLive((current) => (current ? { ...current, reasoning: current.reasoning + streamEvent.delta } : current));
      } else if (streamEvent.type === "tool_start") {
        setLive((current) =>
          current
            ? {
                ...current,
                steps: [
                  ...current.steps.filter((step) => step.callId !== streamEvent.callId),
                  {
                    callId: streamEvent.callId,
                    name: streamEvent.name,
                    label: streamEvent.label,
                    input: streamEvent.input,
                    status: "running",
                  },
                ],
              }
            : current,
        );
      } else if (streamEvent.type === "tool_result") {
        setLive((current) =>
          current
            ? {
                ...current,
                steps: current.steps.some((step) => step.callId === streamEvent.callId)
                  ? current.steps.map((step) =>
                      step.callId === streamEvent.callId
                        ? { ...step, status: streamEvent.ok ? "done" : "failed", summary: streamEvent.summary }
                        : step,
                    )
                  : [
                      ...current.steps,
                      {
                        callId: streamEvent.callId,
                        name: streamEvent.name,
                        label: streamEvent.label,
                        input: {},
                        status: streamEvent.ok ? "done" : "failed",
                        summary: streamEvent.summary,
                      },
                    ],
              }
            : current,
        );
      } else if (streamEvent.type === "done") {
        completed = streamEvent.conversation;
      } else if (streamEvent.type === "error") {
        throw new Error(streamEvent.message);
      }
    });
    if (!completed) throw new Error("流式响应意外中断，请重试");
    return completed as AgentConversation;
  }

  async function newConversation() {
    if (busy) return;
    setError("");
    setEditing(null);
    setPreviewReport(null);
    try {
      const created = await api<AgentConversation>("/v1/agent/conversations", {
        method: "POST",
        body: JSON.stringify({}),
      });
      setActive(created);
      setDraft("");
      await loadList();
      window.setTimeout(() => composerRef.current?.focus(), 40);
    } catch (reason) {
      setError((reason as Error).message);
    }
  }

  async function openConversation(id: string) {
    if (busy) return;
    setError("");
    setEditing(null);
    try {
      const detail = await api<AgentConversation>(`/v1/agent/conversations/${id}`);
      setActive(detail);
      setPreviewReport(detail.active_report ?? null);
    } catch (reason) {
      setError((reason as Error).message);
    }
  }

  async function removeConversation(event: React.MouseEvent, conv: AgentConversationSummary) {
    event.stopPropagation();
    const ok = await confirm({
      title: "删除分析会话",
      description: `确定删除会话「${conv.title}」吗？会话中已生成的报告仍会完整保留在「报告中心」。`,
      danger: true,
    });
    if (!ok) return;

    try {
      await api(`/v1/agent/conversations/${conv.id}`, { method: "DELETE" });
      toast("分析会话已删除", "warn");
      const items = await loadList();
      if (active?.id === conv.id) {
        if (items[0]) {
          const next = await api<AgentConversation>(`/v1/agent/conversations/${items[0].id}`);
          setActive(next);
          setPreviewReport(next.active_report ?? null);
        } else {
          setActive(null);
          setPreviewReport(null);
        }
      }
    } catch (reason) {
      toast((reason as Error).message, "error");
    }
  }

  function applyScopePrefix(raw: string): string {
    const hints: string[] = [];
    if (scopeGroupId) {
      const groupName = groups.find((g) => g.id === scopeGroupId)?.name;
      if (groupName) hints.push(`研究分组：${groupName}`);
    }
    if (scopeRange) {
      hints.push(`时间窗口：${scopeRange}`);
    }
    if (!hints.length || raw.startsWith("【限定范围")) return raw;
    return `【限定范围：${hints.join("；")}】\n${raw}`;
  }

  async function send(event?: FormEvent, prompt?: string) {
    event?.preventDefault();
    const raw = (prompt ?? draft).trim();
    if (!raw || busy) return;
    const content = prompt ? raw : applyScopePrefix(raw);

    setBusy(true);
    setError("");
    setEditing(null);
    setDraft("");
    try {
      let conversation = active;
      if (!conversation) {
        conversation = await api<AgentConversation>("/v1/agent/conversations", {
          method: "POST",
          body: JSON.stringify({}),
        });
      }
      const optimistic: AgentMessage = {
        id: `pending-${Date.now()}`,
        role: "user",
        content,
        created_at: new Date().toISOString(),
      };
      setActive({ ...conversation, messages: [...conversation.messages, optimistic] });
      const result = await runAgentStream(`/v1/agent/conversations/${conversation.id}/messages/stream`, {
        method: "POST",
        body: JSON.stringify({ content }),
      });
      setActive(result);
      if (result.active_report) {
        setPreviewReport(result.active_report);
      }
      await loadList();
      refreshShell();
    } catch (reason) {
      setError((reason as Error).message);
      if (active) {
        try {
          setActive(await api<AgentConversation>(`/v1/agent/conversations/${active.id}`));
        } catch {
          // keep current view
        }
      }
    } finally {
      setBusy(false);
      setLive(null);
    }
  }

  function composerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  }

  async function retryMessage(messageId: string) {
    if (!active || busy || messageId.startsWith("pending-")) return;
    setBusy(true);
    setError("");
    setEditing(null);
    setActive((current) => rewindConversation(current, messageId));
    try {
      const result = await runAgentStream(
        `/v1/agent/conversations/${active.id}/messages/${messageId}/retry/stream`,
        { method: "POST" },
      );
      setActive(result);
      if (result.active_report) setPreviewReport(result.active_report);
      await loadList();
    } catch (reason) {
      setError((reason as Error).message);
      try {
        setActive(await api<AgentConversation>(`/v1/agent/conversations/${active.id}`));
      } catch {
        // keep current view
      }
    } finally {
      setBusy(false);
      setLive(null);
    }
  }

  async function saveEditedMessage() {
    if (!active || !editing?.content.trim() || busy) return;
    const editedMessage = { id: editing.id, content: editing.content.trim() };
    setBusy(true);
    setError("");
    setActive((current) => rewindConversation(current, editedMessage.id, editedMessage.content));
    setEditing(null);
    try {
      const result = await runAgentStream(
        `/v1/agent/conversations/${active.id}/messages/${editedMessage.id}/stream`,
        { method: "PATCH", body: JSON.stringify({ content: editedMessage.content }) },
      );
      setActive(result);
      if (result.active_report) setPreviewReport(result.active_report);
      await loadList();
    } catch (reason) {
      setError((reason as Error).message);
      try {
        setActive(await api<AgentConversation>(`/v1/agent/conversations/${active.id}`));
      } catch {
        // keep current view
      }
    } finally {
      setBusy(false);
      setLive(null);
    }
  }

  async function copyMessage(message: AgentMessage) {
    try {
      await copyTextToClipboard(message.content);
      setCopiedMessageId(message.id);
      if (copyResetTimeout.current !== null) window.clearTimeout(copyResetTimeout.current);
      copyResetTimeout.current = window.setTimeout(() => {
        setCopiedMessageId("");
        copyResetTimeout.current = null;
      }, 1600);
    } catch {
      toast("复制失败，请手动选择内容复制", "error");
    }
  }

  async function openReport(reportId: string) {
    setError("");
    try {
      const report =
        active?.active_report?.id === reportId
          ? active.active_report
          : await api<Report>(`/v1/reports/${reportId}`);
      setPreviewReport(report);
    } catch (reason) {
      toast((reason as Error).message, "error");
    }
  }

  const groupedConversations = useMemo(() => {
    const order: Array<"今天" | "近 7 天" | "更早"> = ["今天", "近 7 天", "更早"];
    return order
      .map((label) => ({
        label,
        items: conversations.filter((item) => conversationGroupLabel(item.updated_at) === label),
      }))
      .filter((group) => group.items.length > 0);
  }, [conversations]);

  const displayedMessages = active ? visibleMessages(active.messages) : [];
  const lastUserMessageId = displayedMessages.filter((message) => message.role === "user").at(-1)?.id;
  const availableReport = previewReport ?? active?.active_report ?? null;

  return (
    <div
      className={`agent-layout ${previewReport ? "" : "no-preview"}`}
      style={{ "--agent-history-w": `${historyWidth}px` } as React.CSSProperties}
    >
      {/* Left History Pane */}
      <aside className="agent-pane history-pane">
        <div className="agent-pane-inner">
          <div className="pane-head">
            <h3>分析会话</h3>
            <button
              type="button"
              className="btn btn-soft btn-sm"
              disabled={busy}
              onClick={() => void newConversation()}
            >
              <PlusIcon width={14} height={14} />
              <span>新建</span>
            </button>
          </div>
          <div className="conv-list">
            {groupedConversations.map((group) => (
              <div key={group.label}>
                <div className="conv-group-title">{group.label}</div>
                {group.items.map((conv) => (
                  <div
                    key={conv.id}
                    role="button"
                    tabIndex={0}
                    className={`conv-item ${active?.id === conv.id ? "active" : ""}`}
                    onClick={() => void openConversation(conv.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        void openConversation(conv.id);
                      }
                    }}
                  >
                    <strong>{conv.title}</strong>
                    <small>{conv.last_message || "开始一段新的市场分析"}</small>
                    <div className="conv-meta">
                      <span className="num">{shortConvTime(conv.updated_at)}</span>
                      <span className="num">{conv.message_count} 条消息</span>
                    </div>
                    <button
                      type="button"
                      className="conv-delete"
                      title="删除会话"
                      aria-label={`删除会话 ${conv.title}`}
                      onClick={(event) => void removeConversation(event, conv)}
                    >
                      <TrashIcon width={13} height={13} />
                    </button>
                  </div>
                ))}
              </div>
            ))}
            {!conversations.length && !loading && (
              <div style={{ padding: "48px 12px", textAlign: "center", fontSize: 13, color: "var(--ink-3)", lineHeight: 1.7 }}>
                还没有分析会话
                <br />
                从右侧发起第一轮情报研究
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          className="agent-resizer"
          role="separator"
          aria-label="调整会话列表宽度"
          aria-orientation="vertical"
          aria-valuemin={HISTORY_MIN_WIDTH}
          aria-valuemax={HISTORY_MAX_WIDTH}
          aria-valuenow={historyWidth}
          title="拖动调整宽度，双击恢复默认"
          onPointerDown={beginHistoryResize}
          onKeyDown={resizeHistoryWithKeyboard}
          onDoubleClick={() => setHistoryWidth(HISTORY_DEFAULT_WIDTH)}
        />
      </aside>

      {/* Center Chat Stream Pane */}
      <section className="agent-pane">
        <div className="pane-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <h3>{active?.title || "智能报告助手"}</h3>
            {health.llmModel && <span className="badge badge-indigo">{health.llmModel}</span>}
          </div>
          {availableReport && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setPreviewReport((current) => (current ? null : active?.active_report ?? null))}
            >
              <ReportsIcon width={14} height={14} />
              <span>{previewReport ? "收起报告预览" : "展开报告预览"}</span>
            </button>
          )}
        </div>

        <div className="scope-bar">
          <span style={{ color: "var(--ink-3)", fontWeight: 600, flexShrink: 0 }}>分析范围：</span>
          <label className="scope-chip">
            <span>分组</span>
            <select
              aria-label="限定研究分组"
              value={scopeGroupId}
              onChange={(event) => setScopeGroupId(event.target.value)}
            >
              <option value="">全部分组</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
          </label>

          <label className="scope-chip">
            <span>时间</span>
            <select
              aria-label="限定时间窗口"
              value={scopeRange}
              onChange={(event) => setScopeRange(event.target.value)}
            >
              <option value="">不限时间</option>
              <option value="近 24 小时">近 24 小时</option>
              <option value="近 7 天">近 7 天</option>
              <option value="近 30 天">近 30 天</option>
            </select>
          </label>

          {!previewReport && (
            <span style={{ marginLeft: "auto", color: "var(--ink-3)", whiteSpace: "nowrap" }}>
              仅基于已入库真实文章生成
            </span>
          )}
        </div>

        {error && (
          <div className="inline-alert error" style={{ margin: "10px 16px 0" }}>
            <span>{error}</span>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setError("")}>
              关闭
            </button>
          </div>
        )}

        <div className="chat-stream">
          {!displayedMessages.length && !loading && !busy && (
            <div className="agent-welcome">
              <div className="agent-welcome-badge">
                <SparkleIcon />
              </div>
              <h2>今天想从信息里看见什么？</h2>
              <p>
                在上方选择关注的研究分组与时间窗口，告诉我分析主题、公司动态或价格信号。我会检索真实入库文章，生成可在线精修的 Markdown 研报。
              </p>
              <div className="starter-grid">
                {starterPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="starter-btn"
                    onClick={() => void send(undefined, prompt)}
                  >
                    <span>{prompt}</span>
                    <span style={{ color: "var(--primary)", fontWeight: 700 }}>→</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {displayedMessages.map((message) => (
            <div className={`msg-row ${message.role}`} key={message.id}>
              <div className="msg-avatar">{message.role === "user" ? "我" : "W"}</div>
              <div className="msg-content">
                <div className="msg-bubble">
                  {message.role === "user" && editing?.id === message.id ? (
                    <div className="msg-editor">
                      <textarea
                        className="textarea"
                        value={editing.content}
                        onChange={(event) => setEditing({ ...editing, content: event.target.value })}
                        rows={3}
                        autoFocus
                      />
                      <div className="msg-editor-actions">
                        <button type="button" className="btn btn-secondary btn-xs" onClick={() => setEditing(null)}>
                          取消
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-xs"
                          disabled={!editing.content.trim() || busy}
                          onClick={() => void saveEditedMessage()}
                        >
                          保存并重新执行
                        </button>
                      </div>
                    </div>
                  ) : message.role === "assistant" ? (
                    <>
                      <AgentProcessDetails
                        process={message.metadata?.process}
                        legacyTools={message.metadata?.tool_events}
                      />
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={{
                          a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
                          img: () => null,
                        }}
                      >
                        {message.content}
                      </ReactMarkdown>
                    </>
                  ) : (
                    <p style={{ whiteSpace: "pre-wrap" }}>{message.content}</p>
                  )}

                  {message.role === "assistant" && message.metadata?.report_id && (
                    <button
                      type="button"
                      className="embedded-report-card"
                      onClick={() => void openReport(message.metadata!.report_id!)}
                    >
                      <div className="embedded-report-icon">
                        <ReportsIcon />
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 12, color: "var(--primary)", fontWeight: 700 }}>
                          关联研报 · Markdown Report
                        </div>
                        <strong
                          style={{
                            display: "block",
                            fontSize: 14,
                            color: "var(--ink)",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {message.metadata.report_title || "查看生成的报告"}
                        </strong>
                        <small style={{ color: "var(--ink-3)", fontSize: 12 }}>
                          点击在右侧画布展开预览、在线编辑与一键投递
                        </small>
                      </div>
                      <span className="btn btn-soft btn-sm">查看 →</span>
                    </button>
                  )}
                </div>

                {editing?.id !== message.id && (
                  <div className="msg-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => void copyMessage(message)}
                      title="复制内容"
                    >
                      {copiedMessageId === message.id ? (
                        <>
                          <CheckIcon width={13} height={13} />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <CopyIcon width={13} height={13} />
                          <span>复制</span>
                        </>
                      )}
                    </button>
                    {message.role === "user" &&
                      message.id === lastUserMessageId &&
                      !message.id.startsWith("pending-") && (
                        <>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            disabled={busy}
                            onClick={() => void retryMessage(message.id)}
                          >
                            <SyncIcon width={13} height={13} />
                            <span>重试</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            disabled={busy}
                            onClick={() => setEditing({ id: message.id, content: message.content })}
                          >
                            <EditIcon width={13} height={13} />
                            <span>修改</span>
                          </button>
                        </>
                      )}
                  </div>
                )}
              </div>
            </div>
          ))}

          {busy && <LiveAgentMessage live={live} />}
          <div ref={messagesEnd} />
        </div>

        <form className="chat-composer" onSubmit={(event) => void send(event)}>
          {availableReport && (
            <div className="quick-chips">
              {editPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="quick-chip"
                  onClick={() => {
                    setDraft(prompt);
                    composerRef.current?.focus();
                  }}
                >
                  {prompt}
                </button>
              ))}
            </div>
          )}
          <div className="composer-box">
            <textarea
              ref={composerRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={composerKeyDown}
              placeholder={
                availableReport
                  ? "输入分析指令，或告知如何微调右侧报告…（Enter 发送，Shift + Enter 换行）"
                  : "例如：生成半导体产业链最近 7 天的周报，重点分析价格与产能信号…（Enter 发送）"
              }
              rows={2}
              disabled={busy}
            />
            <button
              type="submit"
              className="composer-send"
              disabled={busy || !draft.trim()}
              aria-label="发送消息"
            >
              <SendIcon width={16} height={16} />
            </button>
          </div>
        </form>
      </section>

      {/* Right Split Report Canvas */}
      {previewReport && (
        <aside className="agent-pane">
          <ReportCanvas
            report={previewReport}
            embedded
            onUpdated={(next) => {
              setPreviewReport(next);
              setActive((current) =>
                current && current.active_report?.id === next.id
                  ? { ...current, active_report: next }
                  : current,
              );
              refreshShell();
            }}
            onClose={() => setPreviewReport(null)}
          />
        </aside>
      )}
    </div>
  );
}

function AgentProcessDetails({
  process,
  legacyTools = [],
}: {
  process?: AgentProcess;
  legacyTools?: AgentToolEvent[];
}) {
  const statuses = process?.statuses ?? [];
  const thoughts = process?.thoughts ?? [];
  const tools = process?.tools ?? legacyTools;
  if (!statuses.length && !thoughts.length && !tools.length) return null;

  const failedCount = tools.filter((tool) => !tool.ok).length;
  const detail =
    [
      thoughts.length ? `${thoughts.length} 段思考` : "",
      tools.length ? `${tools.length} 次工具调用` : "",
    ]
      .filter(Boolean)
      .join(" · ") || "查看分析过程";

  return (
    <details className="process-box">
      <summary>
        <span className={`badge ${failedCount ? "badge-crimson" : "badge-emerald"}`} style={{ padding: "1px 7px" }}>
          {failedCount ? `${failedCount} 项异常` : "已完成"}
        </span>
        <span>思考与工具调用过程</span>
        <span className="process-summary-meta">{detail}</span>
      </summary>

      <div className="process-body">
        {tools.length > 0 && (
          <div>
            <div className="process-section-label">工具调用链</div>
            <div className="process-steps">
              {tools.map((tool, index) => (
                <div
                  className={`tool-step ${tool.ok ? "done" : "failed"}`}
                  key={tool.callId ?? `${tool.name}-${index}`}
                >
                  <span className="tool-step-icon">{tool.ok ? "✓" : "!"}</span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <strong>{tool.label}</strong>
                    <code>{tool.name}</code>
                    {tool.input && Object.keys(tool.input).length > 0 && (
                      <small>{formatToolInput(tool.input)}</small>
                    )}
                    {tool.summary && <small>{tool.summary}</small>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {thoughts.length > 0 && (
          <div>
            <div className="process-section-label">模型推理过程</div>
            <div className="process-steps">
              {thoughts.map((thought, index) => (
                <div className="thought-card" key={`${thought.turn}-${index}`}>
                  <small>第 {thought.turn + 1} 轮思考</small>
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ img: () => null }}>
                    {thought.content}
                  </ReactMarkdown>
                </div>
              ))}
            </div>
          </div>
        )}

        {statuses.length > 0 && !tools.length && (
          <div className="live-statuses">
            {statuses.map((status, index) => (
              <div key={`${status}-${index}`}>✓ {status}</div>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

function LiveAgentMessage({ live }: { live: LiveAgentState | null }) {
  const state = live ?? {
    content: "",
    reasoning: "",
    thoughts: [],
    statuses: ["正在连接智能报告助手"],
    steps: [],
  };

  return (
    <div className="msg-row assistant">
      <div className="msg-avatar">W</div>
      <div className="msg-content">
        <div className="msg-bubble">
          <div className="live-progress">
            <div className="live-title">
              <span className="live-pulse" />
              <span>分析执行中</span>
            </div>
            <div className="live-statuses">
              {state.statuses.map((status, index) => (
                <div
                  key={`${status}-${index}`}
                  className={index === state.statuses.length - 1 ? "current" : ""}
                >
                  {index === state.statuses.length - 1 ? "…" : "✓"} {status}
                </div>
              ))}
            </div>

            {(state.thoughts.length > 0 || state.reasoning) && (
              <div className="thought-card" style={{ marginTop: 10, maxHeight: 160, overflowY: "auto" }}>
                <small>实时思考中</small>
                {[...state.thoughts, state.reasoning].filter(Boolean).map((text, idx) => (
                  <p key={idx} style={{ margin: "4px 0 0", whiteSpace: "pre-wrap" }}>
                    {text}
                  </p>
                ))}
              </div>
            )}

            {state.steps.length > 0 && (
              <div className="process-steps" style={{ marginTop: 10 }}>
                {state.steps.map((step) => (
                  <div className={`tool-step ${step.status}`} key={step.callId}>
                    <span className="tool-step-icon">
                      {step.status === "running" ? "↻" : step.status === "done" ? "✓" : "!"}
                    </span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <strong>{step.label}</strong>
                      <code>{step.name}</code>
                      {Object.keys(step.input).length > 0 && <small>{formatToolInput(step.input)}</small>}
                      {step.summary && <small>{step.summary}</small>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {state.content ? (
            <div>
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
                  img: () => null,
                }}
              >
                {state.content}
              </ReactMarkdown>
              <span className="stream-caret" />
            </div>
          ) : (
            <div style={{ fontSize: 13, color: "var(--ink-3)" }}>正在整理分析结论…</div>
          )}
        </div>
      </div>
    </div>
  );
}

function formatToolInput(input: Record<string, unknown>) {
  const labels: Record<string, string> = {
    groupIds: "分组",
    sourceIds: "公众号",
    name: "名称",
    publishedAfter: "开始",
    publishedBefore: "结束",
    keyword: "关键词",
    limit: "上限",
    articleId: "文章",
    reportId: "报告",
    title: "标题",
    reportType: "类型",
    documentIds: "引用文章",
    editInstruction: "修改要求",
  };
  return Object.entries(input)
    .map(([key, value]) => {
      const display = Array.isArray(value)
        ? key === "documentIds"
          ? `${value.length} 篇`
          : value.join("、")
        : String(value);
      return `${labels[key] ?? key}：${display}`;
    })
    .join(" · ");
}

function distinctText(values: string[]) {
  return values
    .map((value) => value.trim())
    .filter((value, index, all) => Boolean(value) && all.indexOf(value) === index);
}

function visibleMessages(messages: AgentMessage[]) {
  return messages.filter(
    (message) =>
      message.role !== "tool" &&
      Boolean(message.content.trim()) &&
      !(message.role === "assistant" && message.metadata?.tool_calls?.length),
  );
}

function rewindConversation(
  conversation: AgentConversation | null,
  userMessageId: string,
  replacementContent?: string,
) {
  if (!conversation) return conversation;
  const messageIndex = conversation.messages.findIndex((message) => message.id === userMessageId);
  if (messageIndex < 0) return conversation;
  const messages = conversation.messages.slice(0, messageIndex + 1).map((message) =>
    message.id === userMessageId && replacementContent !== undefined
      ? { ...message, content: replacementContent }
      : message,
  );
  return { ...conversation, messages };
}

function clampHistoryWidth(width: number) {
  return Math.min(Math.max(Math.round(width), HISTORY_MIN_WIDTH), HISTORY_MAX_WIDTH);
}
