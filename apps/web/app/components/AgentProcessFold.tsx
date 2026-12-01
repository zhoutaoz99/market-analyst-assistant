"use client";

import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  buildProcessSummaryHeadline,
  fileToolAction,
  formatElapsed,
  formatRequestText,
  formatResponseText,
  resolveBaseToolLabel,
  thinkingTitle,
  toolStepDetail,
  type ProcessThinkingItem,
  type ProcessTimelineStep,
  type ProcessToolItem,
} from "../lib/processSummary";

const ELAPSED_VISIBLE_AFTER_S = 5;
const HEADER_DETAIL_MAX_CHARS = 44;

function DisclosureCaret({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 8 8"
      width="8"
      height="8"
      aria-hidden="true"
      className={`process-caret${open ? " open" : ""}`}
    >
      <path d="M2.2 1.2v5.6L6.6 4z" fill="currentColor" />
    </svg>
  );
}

function ToolStepLabel({
  tool,
  detailMaxChars = 80,
}: {
  tool: ProcessToolItem;
  detailMaxChars?: number;
}) {
  const action = fileToolAction(tool.name, tool.input);
  if (action) {
    return (
      <span className="process-step-label">
        {action.kind === "created" ? `创建 ${action.name}` : `编辑 ${action.name}`}
      </span>
    );
  }
  const baseLabel = resolveBaseToolLabel(tool.name, tool.label);
  const detail = toolStepDetail(tool.name, tool.input, detailMaxChars);
  return (
    <span className="process-step-label">
      {baseLabel}
      {detail ? <span className="process-step-detail">{detail}</span> : null}
    </span>
  );
}

function ProcessElapsed({ startedAt }: { startedAt: number }) {
  const [seconds, setSeconds] = useState(() => Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));

  useEffect(() => {
    const tick = () => setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  if (seconds < ELAPSED_VISIBLE_AFTER_S) return null;
  return (
    <span className="process-live-elapsed" aria-hidden="true">
      {formatElapsed(seconds)}
    </span>
  );
}

function ToolDetailSections({ tool }: { tool: ProcessToolItem }) {
  const requestText = useMemo(() => formatRequestText(tool), [tool]);
  const responseText = useMemo(() => formatResponseText(tool), [tool]);
  if (!requestText && !responseText) return null;

  return (
    <div className="process-tool-details">
      {requestText ? (
        <div className="process-tool-section">
          <div className="process-tool-section-label">请求</div>
          <pre className="process-tool-code">{requestText}</pre>
        </div>
      ) : null}
      {responseText ? (
        <div className="process-tool-section">
          <div className="process-tool-section-label">{tool.status === "failed" ? "错误" : "响应"}</div>
          <pre className={`process-tool-code${tool.status === "failed" ? " error" : ""}`}>{responseText}</pre>
        </div>
      ) : null}
    </div>
  );
}

function ProcessToolRow({
  tool,
  isLive,
}: {
  tool: ProcessToolItem;
  isLive: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const requestText = useMemo(() => formatRequestText(tool), [tool]);
  const responseText = useMemo(() => formatResponseText(tool), [tool]);
  const hasDetails = Boolean(requestText || responseText);
  const running = isLive && tool.status === "running";

  return (
    <div className="process-step-row">
      <button
        type="button"
        className={`process-row-toggle${running ? " running" : ""}`}
        onClick={hasDetails ? () => setExpanded((v) => !v) : undefined}
        aria-expanded={hasDetails ? expanded : undefined}
        aria-busy={running || undefined}
      >
        <span className="process-row-main">
          <ToolStepLabel tool={tool} />
        </span>
        {tool.status === "failed" ? <span className="process-row-error-tag">失败</span> : null}
        {hasDetails ? <DisclosureCaret open={expanded} /> : null}
      </button>
      {expanded && hasDetails ? (
        <div className="process-row-body">
          <ToolDetailSections tool={tool} />
        </div>
      ) : null}
    </div>
  );
}

function ProcessThinkingRow({ item }: { item: ProcessThinkingItem }) {
  const [expanded, setExpanded] = useState(false);
  const title = useMemo(() => thinkingTitle(item.content), [item.content]);

  return (
    <div className="process-step-row">
      <button
        type="button"
        className="process-row-toggle"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <span className="process-row-main">
          <span className="process-step-label">{expanded ? "深度思考" : title || "深度思考"}</span>
        </span>
        <DisclosureCaret open={expanded} />
      </button>
      {expanded ? (
        <div className="process-thinking-body">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ img: () => null }}>
            {item.content}
          </ReactMarkdown>
        </div>
      ) : null}
    </div>
  );
}

interface AgentProcessFoldProps {
  steps: ProcessTimelineStep[];
  isStreaming?: boolean;
  liveStatusText?: string;
  startedAt?: number;
}

/**
 * Minimal collapsible execution trace matching the wec-work conversation style:
 * - Collapsed by default in both history and live generation.
 * - Headline summarizes file creations/updates, commands run, and other tool calls.
 * - Expanding opens a single clean hairline-divided card where each step expands Request/Response.
 */
export function AgentProcessFold({
  steps,
  isStreaming = false,
  liveStatusText,
  startedAt,
}: AgentProcessFoldProps) {
  const [expanded, setExpanded] = useState(false);

  const tools = useMemo(
    () => steps.filter((s): s is { kind: "tool"; item: ProcessToolItem } => s.kind === "tool").map((s) => s.item),
    [steps],
  );
  const thinkingCount = useMemo(
    () => steps.filter((s) => s.kind === "thinking").length,
    [steps],
  );

  if (!isStreaming && steps.length === 0) {
    return null;
  }

  const singleTool = !isStreaming && steps.length === 1 && steps[0].kind === "tool" ? steps[0].item : null;
  const singleHasDetails = singleTool
    ? Boolean(formatRequestText(singleTool) || formatResponseText(singleTool))
    : false;
  const latestStep = isStreaming ? steps[steps.length - 1] ?? null : null;
  const headline = buildProcessSummaryHeadline(tools, thinkingCount);

  const canOpen = singleTool ? singleHasDetails : steps.length > 0;
  const showBody = expanded && canOpen;

  const headerKey = singleTool
    ? `single:${singleTool.id}`
    : latestStep
      ? latestStep.kind === "tool"
        ? `live-tool:${latestStep.item.id}`
        : `live-think:${latestStep.item.id}`
      : isStreaming
        ? `live-status:${liveStatusText ?? ""}`
        : "summary";

  return (
    <div className={`process-summary${isStreaming ? " live" : ""}`}>
      <button
        type="button"
        className={`process-summary-toggle${isStreaming ? " live" : ""}`}
        onClick={canOpen ? () => setExpanded((v) => !v) : undefined}
        aria-expanded={canOpen ? expanded : undefined}
        aria-busy={isStreaming || undefined}
      >
        {isStreaming ? (
          <span className="process-live-dots" aria-hidden="true">
            <span className="process-dot" />
            <span className="process-dot" />
            <span className="process-dot" />
          </span>
        ) : null}

        <span className={`process-summary-text${isStreaming ? " shimmer" : ""}`} aria-live={isStreaming ? "polite" : undefined}>
          <span key={headerKey} className="process-label-swap">
            {singleTool ? (
              <ToolStepLabel tool={singleTool} detailMaxChars={HEADER_DETAIL_MAX_CHARS} />
            ) : latestStep ? (
              latestStep.kind === "tool" ? (
                <ToolStepLabel tool={latestStep.item} detailMaxChars={HEADER_DETAIL_MAX_CHARS} />
              ) : (
                thinkingTitle(latestStep.item.content) || "深度思考中"
              )
            ) : isStreaming ? (
              liveStatusText || "正在理解需求并规划步骤"
            ) : (
              headline
            )}
          </span>
        </span>

        {isStreaming && startedAt ? <ProcessElapsed startedAt={startedAt} /> : null}
        {canOpen ? <DisclosureCaret open={expanded} /> : null}
      </button>

      {showBody && singleTool ? (
        <div className="process-summary-body single">
          <ToolDetailSections tool={singleTool} />
        </div>
      ) : showBody ? (
        <div className="process-summary-body">
          {steps.map((step) =>
            step.kind === "thinking" ? (
              <ProcessThinkingRow key={step.item.id} item={step.item} />
            ) : (
              <ProcessToolRow key={step.item.id} tool={step.item} isLive={isStreaming} />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
