"use client";

import { FormEvent, KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, formatDate } from "../lib/api";
import { AgentConversation, AgentConversationSummary, AgentMessage, Report } from "../lib/types";

const starterPrompts = [
  "生成今天的市场情报日报，覆盖全部公众号，重点关注公司动态和价格信号",
  "生成本周周报，按行业主题归纳，并列出下周值得跟踪的事项",
  "查询最近 7 天的文章，找出反复出现的市场趋势并形成专题报告",
];

const editPrompts = ["把核心摘要压缩为三条", "加强风险与不确定性分析", "改成适合管理层阅读的语气"];

export function AgentView() {
  const [conversations, setConversations] = useState<AgentConversationSummary[]>([]);
  const [active, setActive] = useState<AgentConversation | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const messagesEnd = useRef<HTMLDivElement>(null);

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
  }, [active?.messages, busy]);

  async function newConversation() {
    setError("");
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
      const result = await api<AgentConversation>(`/v1/agent/conversations/${conversation.id}/messages`, {
        method: "POST", body: JSON.stringify({ content }),
      });
      setActive(result);
      await loadList();
    } catch (reason) {
      setError((reason as Error).message);
      if (active) {
        try { setActive(await api<AgentConversation>(`/v1/agent/conversations/${active.id}`)); } catch { /* keep current view */ }
      }
    } finally { setBusy(false); }
  }

  function composerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <div className="agent-shell">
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
      </aside>

      <section className="agent-chat panel">
        <header className="agent-chat-head">
          <div className="agent-avatar">澄</div>
          <div><h2>市场分析 Agent</h2><p><i /> 可查询分组、公众号与任意时间段文章</p></div>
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
              <div className="message-author">{message.role === "user" ? "你" : "澄"}</div>
              <div className="message-body">
                {message.role === "assistant" ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
                    a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
                    img: () => null,
                  }}>{message.content}</ReactMarkdown>
                ) : <p>{message.content}</p>}
                {message.metadata?.tool_events?.length ? (
                  <div className="agent-tool-events">
                    {message.metadata.tool_events.map((tool, index) => (
                      <span className={tool.ok ? "" : "failed"} key={`${tool.name}-${index}`}>{tool.ok ? "✓" : "!"} {tool.label}</span>
                    ))}
                  </div>
                ) : null}
              </div>
            </article>
          ))}
          {busy && <article className="agent-message assistant thinking"><div className="message-author">澄</div><div className="message-body"><span /><span /><span /><small>正在检索资料并分析…</small></div></article>}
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

      <ReportPreview report={active?.active_report ?? null} />
    </div>
  );
}

function ReportPreview({ report }: { report: Report | null }) {
  function download() {
    if (!report) return;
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
        <div><p className="eyebrow">LIVE REPORT</p><h2>{report?.title ?? "报告预览"}</h2></div>
        {report && <button className="secondary" onClick={download}>↓ 下载 .md</button>}
      </div>
      {report ? (
        <>
          <div className="agent-report-meta"><span>{report.report_type === "daily" ? "日报" : report.report_type === "weekly" ? "周报" : "月报"}</span><span>{report.document_count} 篇文章</span><span>{report.source_count} 个来源</span><span>{formatDate(report.updated_at ?? report.created_at)}</span></div>
          <div className="article-markdown agent-report-content">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
              a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
              img: () => null,
            }}>{report.content_markdown}</ReactMarkdown>
          </div>
        </>
      ) : (
        <div className="agent-report-empty"><span>▤</span><b>报告将在这里实时呈现</b><p>让 Agent 生成日报或周报后，可继续通过对话调整内容并下载 Markdown 文件。</p></div>
      )}
    </aside>
  );
}

function visibleMessages(messages: AgentMessage[]) {
  return messages.filter((message) => message.role !== "tool" && Boolean(message.content.trim()));
}
