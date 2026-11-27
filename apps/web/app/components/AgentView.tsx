"use client";

import { FormEvent, KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, formatDate, streamApi } from "../lib/api";
import {
  AgentConversation,
  AgentConversationSummary,
  AgentMessage,
  AgentProcess,
  AgentStreamEvent,
  AgentToolEvent,
  Report,
} from "../lib/types";

const starterPrompts = [
  "生成今天的市场情报日报，覆盖全部公众号，重点关注公司动态和价格信号",
  "生成本周周报，按行业主题归纳，并列出下周值得跟踪的事项",
  "查询最近 7 天的文章，找出反复出现的市场趋势并形成专题报告",
];

const editPrompts = ["把核心摘要压缩为三条", "加强风险与不确定性分析", "改成适合管理层阅读的语气"];
const HISTORY_DEFAULT_WIDTH = 178;
const HISTORY_MIN_WIDTH = 140;
const HISTORY_MAX_WIDTH = 320;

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

export function AgentView() {
  const [conversations, setConversations] = useState<AgentConversationSummary[]>([]);
  const [active, setActive] = useState<AgentConversation | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; content: string } | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState("");
  const [live, setLive] = useState<LiveAgentState | null>(null);
  const [previewReport, setPreviewReport] = useState<Report | null>(null);
  const [historyWidth, setHistoryWidth] = useState(HISTORY_DEFAULT_WIDTH);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const messagesEnd = useRef<HTMLDivElement>(null);
  const stopHistoryResize = useRef<(() => void) | null>(null);
  const copyResetTimeout = useRef<number | null>(null);

  const loadList = useCallback(async () => {
    const result = await api<{ items: AgentConversationSummary[] }>("/v1/agent/conversations");
    setConversations(result.items);
    return result.items;
  }, []);

  useEffect(() => {
    void loadList()
      .then(async (items) => {
        if (items[0]) setActive(await api<AgentConversation>(`/v1/agent/conversations/${items[0].id}`));
      })
      .catch((reason) => setError((reason as Error).message))
      .finally(() => setLoading(false));
  }, [loadList]);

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
        setLive((current) => current ? {
          ...current,
          statuses: current.statuses.at(-1) === streamEvent.message
            ? current.statuses
            : [...current.statuses, streamEvent.message].slice(-8),
        } : current);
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
        setLive((current) => current ? { ...current, content: current.content + streamEvent.delta } : current);
      } else if (streamEvent.type === "assistant_reasoning_delta") {
        setLive((current) => current
          ? { ...current, reasoning: current.reasoning + streamEvent.delta }
          : current);
      } else if (streamEvent.type === "tool_start") {
        setLive((current) => current ? {
          ...current,
          steps: [...current.steps.filter((step) => step.callId !== streamEvent.callId), {
            callId: streamEvent.callId,
            name: streamEvent.name,
            label: streamEvent.label,
            input: streamEvent.input,
            status: "running",
          }],
        } : current);
      } else if (streamEvent.type === "tool_result") {
        setLive((current) => current ? {
          ...current,
          steps: current.steps.some((step) => step.callId === streamEvent.callId)
            ? current.steps.map((step) => step.callId === streamEvent.callId
                ? { ...step, status: streamEvent.ok ? "done" : "failed", summary: streamEvent.summary }
                : step)
            : [...current.steps, {
                callId: streamEvent.callId,
                name: streamEvent.name,
                label: streamEvent.label,
                input: {},
                status: streamEvent.ok ? "done" : "failed",
                summary: streamEvent.summary,
              }],
        } : current);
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
    setError("");
    setEditing(null);
    setPreviewReport(null);
    try {
      const created = await api<AgentConversation>("/v1/agent/conversations", {
        method: "POST", body: JSON.stringify({}),
      });
      setActive(created);
      setDraft("");
      await loadList();
    } catch (reason) { setError((reason as Error).message); }
  }

  async function openConversation(id: string) {
    if (busy) return;
    setError("");
    setEditing(null);
    setPreviewReport(null);
    try { setActive(await api<AgentConversation>(`/v1/agent/conversations/${id}`)); }
    catch (reason) { setError((reason as Error).message); }
  }

  async function removeConversation(event: React.MouseEvent, id: string) {
    event.stopPropagation();
    if (!window.confirm("删除这段对话？已生成的报告仍会保留在报告中心。")) return;
    try {
      await api(`/v1/agent/conversations/${id}`, { method: "DELETE" });
      const items = await loadList();
      if (active?.id === id) {
        setPreviewReport(null);
        setActive(items[0] ? await api<AgentConversation>(`/v1/agent/conversations/${items[0].id}`) : null);
      }
    } catch (reason) { setError((reason as Error).message); }
  }

  async function send(event?: FormEvent, prompt?: string) {
    event?.preventDefault();
    const content = (prompt ?? draft).trim();
    if (!content || busy) return;
    setBusy(true);
    setError("");
    setEditing(null);
    setDraft("");
    try {
      let conversation = active;
      if (!conversation) {
        conversation = await api<AgentConversation>("/v1/agent/conversations", {
          method: "POST", body: JSON.stringify({}),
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
        method: "POST", body: JSON.stringify({ content }),
      });
      setActive(result);
      setPreviewReport((current) => current && result.active_report?.id === current.id
        ? result.active_report : current);
      await loadList();
    } catch (reason) {
      setError((reason as Error).message);
      if (active) {
        try { setActive(await api<AgentConversation>(`/v1/agent/conversations/${active.id}`)); } catch { /* keep current view */ }
      }
    } finally { setBusy(false); setLive(null); }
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
      setPreviewReport((current) => current && result.active_report?.id === current.id
        ? result.active_report : current);
      await loadList();
    } catch (reason) {
      setError((reason as Error).message);
      try { setActive(await api<AgentConversation>(`/v1/agent/conversations/${active.id}`)); } catch { /* keep current view */ }
    } finally { setBusy(false); setLive(null); }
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
      setPreviewReport((current) => current && result.active_report?.id === current.id
        ? result.active_report : current);
      await loadList();
    } catch (reason) {
      setError((reason as Error).message);
      try { setActive(await api<AgentConversation>(`/v1/agent/conversations/${active.id}`)); } catch { /* keep current view */ }
    } finally { setBusy(false); setLive(null); }
  }

  async function copyMessage(message: AgentMessage) {
    try {
      await writeClipboard(message.content);
      setCopiedMessageId(message.id);
      if (copyResetTimeout.current !== null) window.clearTimeout(copyResetTimeout.current);
      copyResetTimeout.current = window.setTimeout(() => {
        setCopiedMessageId("");
        copyResetTimeout.current = null;
      }, 1600);
    } catch {
      setError("复制失败，请手动选择消息内容复制");
    }
  }

  const lastUserMessageId = active
    ? visibleMessages(active.messages).filter((message) => message.role === "user").at(-1)?.id
    : undefined;

  async function openReport(reportId: string) {
    setError("");
    try {
      const report = active?.active_report?.id === reportId
        ? active.active_report
        : await api<Report>(`/v1/reports/${reportId}`);
      setPreviewReport(report);
    } catch (reason) { setError((reason as Error).message); }
  }

  return (
    <div
      className={`agent-shell ${previewReport ? "report-open" : ""}`}
      style={{ "--agent-history-width": `${historyWidth}px` } as React.CSSProperties}
    >
      <aside className="agent-history panel">
        <div className="agent-history-head">
          <div><p className="eyebrow">CONVERSATIONS</p><h2>分析会话</h2></div>
          <button className="agent-new" onClick={() => void newConversation()} title="新建对话">＋</button>
        </div>
        <div className="agent-history-list">
          {conversations.map((conversation) => (
            <button
              key={conversation.id}
              className={active?.id === conversation.id ? "active" : ""}
              onClick={() => void openConversation(conversation.id)}
            >
              <span><b>{conversation.title}</b><small>{conversation.last_message || "开始一段新分析"}</small></span>
              <i onClick={(event) => void removeConversation(event, conversation.id)} title="删除">×</i>
            </button>
          ))}
          {!conversations.length && !loading && <div className="agent-history-empty">还没有对话<br />从右侧选择一个任务开始</div>}
        </div>
        <button
          type="button"
          className="agent-history-resizer"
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

      <section className="agent-chat panel">
        <header className="agent-chat-head">
          <div className="agent-avatar">W</div>
          <div><h2>智能报告助手</h2><p><i /> 可查询分组、公众号与任意时间段文章</p></div>
        </header>

        {error && <div className="notice error agent-error">{error}<button onClick={() => setError("")}>×</button></div>}

        <div className="agent-messages">
          {(!active || !visibleMessages(active.messages).length) && !loading && (
            <div className="agent-welcome">
              <span>✦</span>
              <p className="eyebrow">CONVERSATIONAL ANALYST</p>
              <h2>今天想从信息里看见什么？</h2>
              <p>描述对象、时间范围与关注重点。我会检索真实入库文章，生成可继续对话微调的 Markdown 报告。</p>
              <div>{starterPrompts.map((prompt) => <button key={prompt} onClick={() => void send(undefined, prompt)}>{prompt}<i>→</i></button>)}</div>
            </div>
          )}

          {active && visibleMessages(active.messages).map((message) => (
            <article className={`agent-message ${message.role}`} key={message.id}>
              <div className="message-author">{message.role === "user" ? "你" : "W"}</div>
              <div className="message-body">
                {message.role === "user" && editing?.id === message.id ? (
                  <div className="agent-message-editor">
                    <textarea
                      value={editing.content}
                      onChange={(event) => setEditing({ ...editing, content: event.target.value })}
                      rows={3}
                      autoFocus
                    />
                    <div><button onClick={() => setEditing(null)}>取消</button><button onClick={() => void saveEditedMessage()} disabled={!editing.content.trim() || busy}>保存并重新执行</button></div>
                  </div>
                ) : message.role === "assistant" ? (
                  <>
                    <AgentProcessDetails
                      process={message.metadata?.process}
                      legacyTools={message.metadata?.tool_events}
                    />
                    <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
                      a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
                      img: () => null,
                    }}>{message.content}</ReactMarkdown>
                  </>
                ) : <p>{message.content}</p>}
                {message.role === "assistant" && message.metadata?.report_id && (
                  <button className="agent-report-link" onClick={() => void openReport(message.metadata!.report_id!)}>
                    <span>▤</span>
                    <div><small>MARKDOWN REPORT</small><b>{message.metadata.report_title || "查看生成的报告"}</b></div>
                    <i>打开预览 →</i>
                  </button>
                )}
                {editing?.id !== message.id && message.role === "user" && (
                  <div className="agent-message-actions">
                    <button onClick={() => void copyMessage(message)} title="复制消息内容">
                      {copiedMessageId === message.id ? "✓ 已复制" : <><CopyIcon />复制</>}
                    </button>
                    {message.id === lastUserMessageId && !message.id.startsWith("pending-") && (
                      <>
                        <button onClick={() => void retryMessage(message.id)} disabled={busy} title="按当前消息内容重新执行">↻ 重试</button>
                        <button onClick={() => setEditing({ id: message.id, content: message.content })} disabled={busy} title="修改消息后重新执行">✎ 修改</button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </article>
          ))}
          {busy && <LiveAgentMessage live={live} />}
          <div ref={messagesEnd} />
        </div>

        <form className="agent-composer" onSubmit={(event) => void send(event)}>
          {active?.active_report && (
            <div className="agent-edit-shortcuts">
              <span>继续微调：</span>{editPrompts.map((prompt) => <button type="button" key={prompt} onClick={() => setDraft(prompt)}>{prompt}</button>)}
            </div>
          )}
          <div>
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={composerKeyDown}
              placeholder={active?.active_report ? "告诉 Agent 如何微调当前报告…" : "例如：生成新能源分组最近 7 天的周报，重点分析价格与订单信号"}
              rows={2}
              disabled={busy}
            />
            <button className="agent-send" disabled={busy || !draft.trim()} aria-label="发送">↑</button>
          </div>
          <small>Enter 发送 · Shift + Enter 换行 · 报告仅基于已入库文章生成</small>
        </form>
      </section>

      {previewReport && <button className="agent-report-backdrop" aria-label="关闭报告预览" onClick={() => setPreviewReport(null)} />}
      {previewReport && <ReportPreview report={previewReport} onClose={() => setPreviewReport(null)} />}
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
  const detail = [
    thoughts.length ? `${thoughts.length} 段思考` : "",
    tools.length ? `${tools.length} 次工具调用` : "",
  ].filter(Boolean).join(" · ") || "查看分析过程";

  return (
    <details className="agent-process">
      <summary>
        <span className={failedCount ? "has-failure" : ""}>{failedCount ? "!" : "✓"}</span>
        <b>思考与调用过程</b>
        <small>{detail}</small>
        <i>⌄</i>
      </summary>
      <div className="agent-process-body">
        {statuses.length > 0 && (
          <section className="agent-process-section">
            <b>执行阶段</b>
            <div className="agent-process-statuses">
              {statuses.map((status, index) => (
                <div key={`${status}-${index}`}><i>✓</i><span>{status}</span></div>
              ))}
            </div>
          </section>
        )}
        {thoughts.length > 0 && (
          <section className="agent-process-section">
            <b>思考内容</b>
            <div className="agent-process-thoughts">
              {thoughts.map((thought, index) => (
                <div className="agent-process-thought" key={`${thought.turn}-${index}`}>
                  <small>第 {thought.turn + 1} 轮</small>
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ img: () => null }}>
                    {thought.content}
                  </ReactMarkdown>
                </div>
              ))}
            </div>
          </section>
        )}
        {tools.length > 0 && (
          <section className="agent-process-section">
            <b>工具调用链</b>
            <div className="agent-live-tools">
              {tools.map((tool, index) => (
                <div className={`agent-live-tool ${tool.ok ? "done" : "failed"}`} key={tool.callId ?? `${tool.name}-${index}`}>
                  <i>{tool.ok ? "✓" : "!"}</i>
                  <div>
                    <b>{tool.label}<code>{tool.name}</code></b>
                    {tool.input && Object.keys(tool.input).length > 0 && <small>{formatToolInput(tool.input)}</small>}
                    {tool.summary && <small>{tool.summary}</small>}
                  </div>
                </div>
              ))}
            </div>
          </section>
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
    <article className="agent-message assistant live-response">
      <div className="message-author">W</div>
      <div className="message-body">
        <div className="agent-live-progress">
          <div className="agent-live-title"><span className="live-pulse" />分析进度</div>
          <div className="agent-live-statuses">
            {state.statuses.map((status, index) => (
              <div className={index === state.statuses.length - 1 ? "current" : ""} key={`${status}-${index}`}>
                <i>{index === state.statuses.length - 1 ? "…" : "✓"}</i><span>{status}</span>
              </div>
            ))}
          </div>
          {(state.thoughts.length > 0 || state.reasoning) && (
            <div className="agent-live-reasoning">
              <b>思考中</b>
              {[...state.thoughts, state.reasoning].filter(Boolean).map((thought, index) => (
                <p key={index}>{thought}</p>
              ))}
            </div>
          )}
          {state.steps.length > 0 && (
            <div className="agent-live-tools">
              {state.steps.map((step) => (
                <div className={`agent-live-tool ${step.status}`} key={step.callId}>
                  <i>{step.status === "running" ? "↻" : step.status === "done" ? "✓" : "!"}</i>
                  <div>
                    <b>{step.label}<code>{step.name}</code></b>
                    {Object.keys(step.input).length > 0 && <small>{formatToolInput(step.input)}</small>}
                    {step.summary && <small>{step.summary}</small>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        {state.content ? (
          <div className="agent-live-content">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
              a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
              img: () => null,
            }}>{state.content}</ReactMarkdown>
            <span className="stream-caret" />
          </div>
        ) : <div className="agent-live-wait"><span /><span /><span /></div>}
      </div>
    </article>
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
  return Object.entries(input).map(([key, value]) => {
    const display = Array.isArray(value)
      ? (key === "documentIds" ? `${value.length} 篇` : value.join("、"))
      : String(value);
    return `${labels[key] ?? key}：${display}`;
  }).join(" · ");
}

function distinctText(values: string[]) {
  return values.map((value) => value.trim()).filter((value, index, all) =>
    Boolean(value) && all.indexOf(value) === index);
}

function CopyIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1Zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm0 16H8V7h11v14Z" />
    </svg>
  );
}

async function writeClipboard(content: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(content);
      return;
    } catch { /* Fall back for browsers that deny the async clipboard API. */ }
  }
  const textarea = document.createElement("textarea");
  textarea.value = content;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("clipboard unavailable");
}

function ReportPreview({ report, onClose }: { report: Report; onClose: () => void }) {
  function download() {
    const blob = new Blob([report.content_markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${report.title.replace(/[\\/:*?"<>|]/g, "-")}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <aside className="agent-report panel">
      <div className="agent-report-head">
        <div><p className="eyebrow">REPORT PREVIEW</p><h2>{report.title}</h2></div>
        <div className="agent-report-actions"><button className="secondary" onClick={download}>↓ 下载 .md</button><button className="agent-report-close" onClick={onClose} aria-label="关闭报告预览">×</button></div>
      </div>
      <div className="agent-report-meta"><span>{report.report_type === "daily" ? "日报" : report.report_type === "weekly" ? "周报" : "月报"}</span><span>{report.document_count} 篇文章</span><span>{report.source_count} 个来源</span><span>{formatDate(report.updated_at ?? report.created_at)}</span></div>
      <div className="article-markdown agent-report-content">
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
          a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
          img: () => null,
        }}>{report.content_markdown}</ReactMarkdown>
      </div>
    </aside>
  );
}

function visibleMessages(messages: AgentMessage[]) {
  return messages.filter((message) => message.role !== "tool"
    && Boolean(message.content.trim())
    && !(message.role === "assistant" && message.metadata?.tool_calls?.length));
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
