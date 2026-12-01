"use client";

import { FormEvent, KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, streamApi } from "../lib/api";
import { copyTextToClipboard } from "../lib/markdown";
import { buildTimelineFromProcess, type ProcessTimelineStep } from "../lib/processSummary";
import type {
  AgentConversation,
  AgentConversationSummary,
  AgentMessage,
  AgentStreamEvent,
  Group,
  Report,
} from "../lib/types";
import { AgentProcessFold } from "./AgentProcessFold";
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
  StopIcon,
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

interface LiveAgentState {
  startedAt: number;
  turn: number;
  content: string;
  statusText: string;
  steps: ProcessTimelineStep[];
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
  const [stopping, setStopping] = useState(false);
  const [editing, setEditing] = useState<{ id: string; content: string } | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState("");
  const [live, setLive] = useState<LiveAgentState | null>(null);
  const [previewReport, setPreviewReport] = useState<Report | null>(null);
  const [historyWidth, setHistoryWidth] = useState(HISTORY_DEFAULT_WIDTH);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const messagesEnd = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const activeRunConversationIdRef = useRef<string | null>(null);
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
  }, [active?.messages, busy, live?.content.length, live?.steps.length]);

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
    setLive({
      startedAt: Date.now(),
      turn: 0,
      content: "",
      statusText: "正在理解需求并规划步骤",
      steps: [],
    });
    await streamApi<AgentStreamEvent>(path, init, (streamEvent) => {
      if (streamEvent.type === "status") {
        setLive((current) =>
          current ? { ...current, statusText: streamEvent.message } : current,
        );
      } else if (streamEvent.type === "assistant_start") {
        setLive((current) => {
          if (!current) return current;
          const settledSteps = current.steps.map((step) =>
            step.kind === "thinking" && step.item.isStreaming
              ? { ...step, item: { ...step.item, isStreaming: false } }
              : step,
          );
          return {
            ...current,
            turn: streamEvent.turn,
            content: "",
            steps: settledSteps,
          };
        });
      } else if (streamEvent.type === "assistant_delta") {
        setLive((current) => (current ? { ...current, content: current.content + streamEvent.delta } : current));
      } else if (streamEvent.type === "assistant_reasoning_delta") {
        setLive((current) => {
          if (!current) return current;
          const thinkId = `live-think-${current.turn}`;
          const last = current.steps[current.steps.length - 1];
          if (last && last.kind === "thinking" && last.item.id === thinkId) {
            return {
              ...current,
              steps: [
                ...current.steps.slice(0, -1),
                {
                  kind: "thinking",
                  item: {
                    ...last.item,
                    content: last.item.content + streamEvent.delta,
                    isStreaming: true,
                  },
                },
              ],
            };
          }
          return {
            ...current,
            steps: [
              ...current.steps,
              {
                kind: "thinking",
                item: {
                  id: thinkId,
                  turn: current.turn,
                  content: streamEvent.delta,
                  isStreaming: true,
                },
              },
            ],
          };
        });
      } else if (streamEvent.type === "tool_start") {
        setLive((current) => {
          if (!current) return current;
          const filtered = current.steps.filter(
            (step) => !(step.kind === "tool" && step.item.id === streamEvent.callId),
          );
          return {
            ...current,
            steps: [
              ...filtered,
              {
                kind: "tool",
                item: {
                  id: streamEvent.callId,
                  name: streamEvent.name,
                  label: streamEvent.label,
                  input: streamEvent.input,
                  status: "running",
                },
              },
            ],
          };
        });
      } else if (streamEvent.type === "tool_update") {
        setLive((current) =>
          current
            ? {
                ...current,
                steps: current.steps.map((step) =>
                  step.kind === "tool" && step.item.id === streamEvent.callId
                    ? { ...step, item: { ...step.item, summary: streamEvent.message } }
                    : step,
                ),
              }
            : current,
        );
      } else if (streamEvent.type === "tool_result") {
        setLive((current) => {
          if (!current) return current;
          const exists = current.steps.some(
            (step) => step.kind === "tool" && step.item.id === streamEvent.callId,
          );
          return {
            ...current,
            steps: exists
              ? current.steps.map((step) =>
                  step.kind === "tool" && step.item.id === streamEvent.callId
                    ? {
                        ...step,
                        item: {
                          ...step.item,
                          status: streamEvent.ok ? "done" : "failed",
                          summary: streamEvent.summary,
                          output: streamEvent.output,
                        },
                      }
                    : step,
                )
              : [
                  ...current.steps,
                  {
                    kind: "tool",
                    item: {
                      id: streamEvent.callId,
                      name: streamEvent.name,
                      label: streamEvent.label,
                      input: {},
                      status: streamEvent.ok ? "done" : "failed",
                      summary: streamEvent.summary,
                      output: streamEvent.output,
                    },
                  },
                ],
          };
        });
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
      activeRunConversationIdRef.current = conversation.id;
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
      activeRunConversationIdRef.current = null;
      setBusy(false);
      setStopping(false);
      setLive(null);
    }
  }

  async function stopGeneration() {
    const convId = activeRunConversationIdRef.current ?? active?.id;
    if (!convId || !busy || stopping) return;
    setStopping(true);
    try {
      await api(`/v1/agent/conversations/${convId}/abort`, { method: "POST" });
    } catch (reason) {
      toast((reason as Error).message, "error");
      setStopping(false);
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
      activeRunConversationIdRef.current = active.id;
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
      activeRunConversationIdRef.current = null;
      setBusy(false);
      setStopping(false);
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
      activeRunConversationIdRef.current = active.id;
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
      activeRunConversationIdRef.current = null;
      setBusy(false);
      setStopping(false);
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
                {message.role === "assistant" && (
                  <AgentProcessFold
                    steps={buildTimelineFromProcess(
                      message.metadata?.process,
                      message.metadata?.tool_events,
                    )}
                  />
                )}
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
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
                        img: () => null,
                      }}
                    >
                      {message.content}
                    </ReactMarkdown>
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
            {busy ? (
              <button
                type="button"
                className="composer-stop"
                disabled={stopping}
                onClick={() => void stopGeneration()}
                title={stopping ? "正在停止…" : "停止生成"}
                aria-label="停止生成"
              >
                <StopIcon width={15} height={15} />
              </button>
            ) : (
              <button
                type="submit"
                className="composer-send"
                disabled={!draft.trim()}
                aria-label="发送消息"
              >
                <SendIcon width={16} height={16} />
              </button>
            )}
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

function LiveAgentMessage({ live }: { live: LiveAgentState | null }) {
  const state = live ?? {
    startedAt: Date.now(),
    turn: 0,
    content: "",
    statusText: "正在连接智能报告助手",
    steps: [],
  };

  return (
    <div className="msg-row assistant">
      <div className="msg-avatar">W</div>
      <div className="msg-content">
        <AgentProcessFold
          steps={state.steps}
          isStreaming
          liveStatusText={state.statusText}
          startedAt={state.startedAt}
        />

        {state.content ? (
          <div className="msg-bubble">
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
        ) : null}
      </div>
    </div>
  );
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
