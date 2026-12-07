import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import { LlmToolCall } from "../llm/llm.service";
import { ReportPromptProfile } from "../reports/report-prompt-templates";
import { ReportsService } from "../reports/reports.service";
import { REPORT_TYPE_LABELS, REPORT_TYPES, ReportType } from "../reports/reports.types";
import { PiAgentRunner } from "./kernel/pi-agent-runner";
import type {
  AgentEvent,
  AgentMessage,
  AgentToolResult,
  AssistantMessage,
  JsonObject,
  ToolCall,
  Usage,
} from "./kernel/pi-loader";
import { ContainerSandboxService } from "./tools/container-sandbox.service";
import { SystemToolsFactory } from "./tools/system-tools.factory";
import { publicToolInput, sanitizeToolOutputForDisplay, toolLabel, toolResultSummary } from "./tools/tool-presenter";
import { BUILTIN_AGENT_SKILLS } from "./workspace/skills.registry";
import { WorkspaceService } from "./workspace/workspace.service";

export interface AgentActorScope {
  tenantId: string;
  userId: string;
  canWriteReports: boolean;
}

export interface StoredMessage {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  tool_name?: string;
  tool_call_id?: string;
  metadata: {
    tool_calls?: LlmToolCall[];
    reasoning_content?: string;
    report_id?: string;
    report_title?: string;
    tool_events?: ToolEvent[];
    process?: AgentProcess;
    model?: string;
    runtime?: string;
    aborted?: boolean;
  };
  created_at: string;
}

interface ToolEvent {
  callId?: string;
  turn?: number;
  name: string;
  ok: boolean;
  label: string;
  input?: Record<string, unknown>;
  summary?: string;
  output?: string;
}

interface AgentProcess {
  statuses: string[];
  thoughts: Array<{ turn: number; content: string }>;
  tools: ToolEvent[];
}

export type AgentProgressEvent =
  | { type: "status"; message: string }
  | { type: "assistant_start"; turn: number }
  | { type: "assistant_delta"; delta: string }
  | { type: "assistant_reasoning_delta"; delta: string }
  | { type: "tool_start"; callId: string; name: string; label: string; input: Record<string, unknown> }
  | { type: "tool_update"; callId: string; name: string; label: string; message: string }
  | { type: "tool_result"; callId: string; name: string; label: string; ok: boolean; summary: string; output?: string };

type ProgressEmitter = (event: AgentProgressEvent) => void;

interface ActiveRunEntry {
  tenantId: string;
  userId: string;
  abortController: AbortController;
}

const EMPTY_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

@Injectable()
export class AgentService {
  private readonly activeRuns = new Map<string, ActiveRunEntry>();

  constructor(
    private readonly db: PostgresService,
    private readonly runner: PiAgentRunner,
    private readonly workspace: WorkspaceService,
    private readonly systemTools: SystemToolsFactory,
    @Inject(forwardRef(() => ReportsService))
    private readonly reports: ReportsService,
    @Optional() private readonly containerSandbox?: ContainerSandboxService,
  ) {}

  async listConversations(scope: AgentActorScope) {
    const result = await this.db.query(
      `SELECT c.id, c.title, c.created_at, c.updated_at,
              count(m.id)::int AS message_count,
              (SELECT left(m2.content, 100) FROM agent_messages m2
               WHERE m2.conversation_id = c.id AND m2.role IN ('user','assistant')
               ORDER BY m2.message_order DESC LIMIT 1) AS last_message
       FROM agent_conversations c
       LEFT JOIN agent_messages m ON m.conversation_id = c.id
       WHERE c.tenant_id = $1 AND c.user_id = $2
       GROUP BY c.id ORDER BY c.updated_at DESC LIMIT 100`,
      [scope.tenantId, scope.userId],
    );
    return { items: result.rows };
  }

  async createConversation(scope: AgentActorScope, title?: string) {
    const id = createId("chat");
    const result = await this.db.query(
      `INSERT INTO agent_conversations(id, tenant_id, user_id, title) VALUES($1, $2, $3, $4) RETURNING *`,
      [id, scope.tenantId, scope.userId, title?.trim().slice(0, 120) || "新对话"],
    );
    return { ...result.rows[0], messages: [], active_report: null };
  }

  async getConversation(scope: AgentActorScope, id: string) {
    const conversation = await this.db.query(
      "SELECT * FROM agent_conversations WHERE id=$1 AND tenant_id=$2 AND user_id=$3",
      [id, scope.tenantId, scope.userId],
    );
    if (!conversation.rowCount) throw new NotFoundException("对话不存在");
    const messages = await this.db.query<StoredMessage>(
      `SELECT id,role,content,tool_name,tool_call_id,metadata,created_at
       FROM agent_messages WHERE conversation_id=$1 ORDER BY message_order`,
      [id],
    );
    const reportId = [...messages.rows].reverse().find((message) => message.metadata?.report_id)?.metadata.report_id;
    let activeReport = null;
    if (reportId) {
      try {
        activeReport = await this.reports.getReport(scope.tenantId, reportId);
      } catch {
        activeReport = null;
      }
    }
    return { ...conversation.rows[0], messages: messages.rows, active_report: activeReport };
  }

  async deleteConversation(scope: AgentActorScope, id: string) {
    const running = this.activeRuns.get(id);
    if (running && running.tenantId === scope.tenantId && running.userId === scope.userId) {
      running.abortController.abort();
    }
    const result = await this.db.query(
      "DELETE FROM agent_conversations WHERE id=$1 AND tenant_id=$2 AND user_id=$3 RETURNING id",
      [id, scope.tenantId, scope.userId],
    );
    if (!result.rowCount) throw new NotFoundException("对话不存在");
    await Promise.all([
      this.containerSandbox?.destroyConversationContainer(scope.tenantId, id).catch(() => undefined),
      this.workspace.removeWorkspace(scope.tenantId, id).catch(() => undefined),
    ]);
    return { deleted: true };
  }

  async abortConversation(scope: AgentActorScope, conversationId: string) {
    const ownerCheck = await this.db.query(
      "SELECT id FROM agent_conversations WHERE id=$1 AND tenant_id=$2 AND user_id=$3",
      [conversationId, scope.tenantId, scope.userId],
    );
    if (!ownerCheck.rowCount) throw new NotFoundException("对话不存在");

    const entry = this.activeRuns.get(conversationId);
    if (!entry || entry.tenantId !== scope.tenantId || entry.userId !== scope.userId) {
      return { aborted: false };
    }
    entry.abortController.abort();
    return { aborted: true };
  }

  async sendMessage(scope: AgentActorScope, conversationId: string, content: string, emit?: ProgressEmitter) {
    const nextContent = content.trim();
    if (!nextContent) throw new BadRequestException("消息内容不能为空");
    return this.withConversationLock(scope, conversationId, (signal) =>
      this.run(scope, conversationId, nextContent, emit, signal),
    );
  }

  async retryMessage(scope: AgentActorScope, conversationId: string, messageId: string, emit?: ProgressEmitter) {
    return this.withConversationLock(scope, conversationId, async (signal) => {
      const ownerCheck = await this.db.query(
        "SELECT id FROM agent_conversations WHERE id=$1 AND tenant_id=$2 AND user_id=$3",
        [conversationId, scope.tenantId, scope.userId],
      );
      if (!ownerCheck.rowCount) throw new NotFoundException("对话不存在");

      const userMessage = await this.db.query<StoredMessage & { message_order: string }>(
        `SELECT id,role,content,message_order FROM agent_messages
         WHERE id=$1 AND conversation_id=$2 AND role='user'`,
        [messageId, conversationId],
      );
      if (!userMessage.rowCount) throw new NotFoundException("要重试的用户消息不存在");

      await this.db.query(
        "DELETE FROM agent_messages WHERE conversation_id=$1 AND message_order>=$2",
        [conversationId, userMessage.rows[0].message_order],
      );
      await this.workspace.resetTransientFiles(scope.tenantId, conversationId).catch(() => undefined);
      return this.run(scope, conversationId, userMessage.rows[0].content, emit, signal);
    });
  }

  async editMessage(
    scope: AgentActorScope,
    conversationId: string,
    messageId: string,
    content: string,
    emit?: ProgressEmitter,
  ) {
    const nextContent = content.trim();
    if (!nextContent) throw new BadRequestException("消息内容不能为空");
    return this.withConversationLock(scope, conversationId, async (signal) => {
      const ownerCheck = await this.db.query(
        "SELECT id FROM agent_conversations WHERE id=$1 AND tenant_id=$2 AND user_id=$3",
        [conversationId, scope.tenantId, scope.userId],
      );
      if (!ownerCheck.rowCount) throw new NotFoundException("对话不存在");

      const userMessage = await this.db.query<StoredMessage & { message_order: string }>(
        `SELECT id,role,content,message_order FROM agent_messages
         WHERE id=$1 AND conversation_id=$2 AND role='user'`,
        [messageId, conversationId],
      );
      if (!userMessage.rowCount) throw new NotFoundException("要修改的用户消息不存在");

      await this.db.query(
        "DELETE FROM agent_messages WHERE conversation_id=$1 AND message_order>=$2",
        [conversationId, userMessage.rows[0].message_order],
      );
      await this.workspace.resetTransientFiles(scope.tenantId, conversationId).catch(() => undefined);
      return this.run(scope, conversationId, nextContent, emit, signal);
    });
  }

  private async withConversationLock<T>(
    scope: AgentActorScope,
    conversationId: string,
    action: (signal: AbortSignal) => Promise<T>,
  ) {
    if (this.activeRuns.has(conversationId)) {
      throw new ConflictException("该对话正在生成回复，请稍候");
    }
    const abortController = new AbortController();
    this.activeRuns.set(conversationId, {
      tenantId: scope.tenantId,
      userId: scope.userId,
      abortController,
    });
    try {
      return await action(abortController.signal);
    } finally {
      this.activeRuns.delete(conversationId);
    }
  }

  private async run(
    scope: AgentActorScope,
    conversationId: string,
    content: string,
    emit?: ProgressEmitter,
    signal?: AbortSignal,
  ) {
    const toolEvents: ToolEvent[] = [];
    const process: AgentProcess = { statuses: [], thoughts: [], tools: toolEvents };
    const updateStatus = (message: string) => {
      if (process.statuses.at(-1) !== message) process.statuses.push(message);
      safeEmit(emit, { type: "status", message });
    };

    updateStatus("正在读取对话上下文");
    const before = await this.getConversation(scope, conversationId);
    const isFirstMessage = !before.messages.some((message) => message.role === "user");

    // Load historical messages before inserting the current user prompt so Pi's runAgentLoop
    // receives history + new user prompt cleanly without duplicating the prompt.
    const storedHistory = await this.db.query<StoredMessage>(
      `SELECT id,role,content,tool_name,tool_call_id,metadata,created_at FROM (
         SELECT * FROM agent_messages WHERE conversation_id=$1 ORDER BY message_order DESC LIMIT 80
       ) recent ORDER BY message_order`,
      [conversationId],
    );

    await this.insertMessage(conversationId, "user", content);
    if (isFirstMessage) {
      await this.db.query(
        "UPDATE agent_conversations SET title=$2,updated_at=now() WHERE id=$1 AND tenant_id=$3 AND user_id=$4",
        [conversationId, content.replace(/\s+/g, " ").slice(0, 42), scope.tenantId, scope.userId],
      );
    }

    const timeLabel = currentTime();
    const existingActiveReport = before.active_report as { id?: string; title?: string } | null;
    const initialActiveReport =
      existingActiveReport?.id && existingActiveReport?.title
        ? { id: existingActiveReport.id, title: existingActiveReport.title }
        : null;

    const promptView =
      typeof this.reports.getReportPrompts === "function"
        ? await this.reports.getReportPrompts(scope.tenantId).catch(() => undefined)
        : undefined;
    const customReportPrompts = promptView?.prompts;
    const reportPromptProfiles = promptView?.profiles;

    const sessionWorkspace = await this.workspace.ensureWorkspace({
      tenantId: scope.tenantId,
      conversationId,
      canWriteReports: scope.canWriteReports,
      currentTimeLabel: timeLabel,
      activeReport: initialActiveReport,
      customReportPrompts,
      reportPromptProfiles,
    });

    let activeReportId: string | undefined;
    let activeReportTitle: string | undefined;
    let model = "";
    let turnIndex = -1;
    const toolMetaByCallId = new Map<string, { label: string; publicInput: Record<string, unknown> }>();

    const tools = this.systemTools.create({
      runContext: {
        tenantId: scope.tenantId,
        userId: scope.userId,
        conversationId,
        canWriteReports: scope.canWriteReports,
        workspaceDir: sessionWorkspace.rootDir,
        bridgeDir: sessionWorkspace.bridgeDir,
        guard: sessionWorkspace.guard,
        getModel: () => model,
        onReportSaved: ({ id, title }) => {
          activeReportId = id;
          activeReportTitle = title;
        },
      },
    });

    const systemPrompt = buildSystemPrompt({
      currentTimeLabel: timeLabel,
      canWriteReports: scope.canWriteReports,
      activeReport: initialActiveReport,
      customReportPrompts,
      reportPromptProfiles,
    });

    const historyMessages = storedHistory.rows.map((row) => storedToPiMessage(row));

    const handleEvent = async (event: AgentEvent) => {
      switch (event.type) {
        case "turn_start": {
          turnIndex += 1;
          safeEmit(emit, { type: "assistant_start", turn: turnIndex });
          updateStatus(turnIndex === 0 ? "正在理解需求并规划步骤" : "正在结合工具结果继续分析");
          break;
        }
        case "message_update": {
          const inner = event.assistantMessageEvent;
          if (inner.type === "text_delta" && inner.delta) {
            safeEmit(emit, { type: "assistant_delta", delta: inner.delta });
          } else if (inner.type === "thinking_delta" && inner.delta) {
            safeEmit(emit, { type: "assistant_reasoning_delta", delta: inner.delta });
          }
          break;
        }
        case "tool_execution_start": {
          const rawArgs = isRecord(event.args) ? event.args : {};
          const label = toolLabel(event.toolName, rawArgs);
          const pubInput = publicToolInput(event.toolName, rawArgs);
          toolMetaByCallId.set(event.toolCallId, { label, publicInput: pubInput });
          safeEmit(emit, {
            type: "tool_start",
            callId: event.toolCallId,
            name: event.toolName,
            label,
            input: pubInput,
          });
          break;
        }
        case "tool_execution_update": {
          const meta = toolMetaByCallId.get(event.toolCallId);
          const preview = extractToolResultText(event.partialResult).replace(/\s+/g, " ").trim().slice(0, 140);
          if (preview) {
            safeEmit(emit, {
              type: "tool_update",
              callId: event.toolCallId,
              name: event.toolName,
              label: meta?.label ?? toolLabel(event.toolName),
              message: preview,
            });
          }
          break;
        }
        case "tool_execution_end": {
          const meta = toolMetaByCallId.get(event.toolCallId);
          const label = meta?.label ?? toolLabel(event.toolName);
          const pubInput = meta?.publicInput ?? {};
          const ok = !event.isError;
          const resultText = extractToolResultText(event.result);
          const summary = toolResultSummary(event.toolName, event.result?.details, ok, resultText);
          const output = sanitizeToolOutputForDisplay(resultText);
          toolEvents.push({
            callId: event.toolCallId,
            turn: Math.max(turnIndex, 0),
            name: event.toolName,
            ok,
            label,
            input: pubInput,
            summary,
            ...(output ? { output } : {}),
          });
          safeEmit(emit, {
            type: "tool_result",
            callId: event.toolCallId,
            name: event.toolName,
            label,
            ok,
            summary,
            ...(output ? { output } : {}),
          });
          break;
        }
        case "message_end": {
          if (event.message.role === "assistant") {
            const assistantMsg = event.message;
            if (assistantMsg.model && assistantMsg.model !== "configured-llm") {
              model = assistantMsg.model;
            }
            const { text, reasoning, toolCalls } = extractAssistantParts(assistantMsg);
            const thought = distinctText([reasoning, toolCalls.length ? text : null]).join("\n\n");
            if (thought) {
              process.thoughts.push({ turn: Math.max(turnIndex, 0), content: thought });
            }
            if (toolCalls.length > 0) {
              await this.insertMessage(conversationId, "assistant", text ?? "", {
                tool_calls: toolCalls.map(toStoredToolCall),
                ...(reasoning ? { reasoning_content: reasoning } : {}),
                runtime: "pi",
              });
            }
          } else if (event.message.role === "toolResult") {
            const toolContent = event.message.content
              .map((part) => (part.type === "text" ? part.text : "[image]"))
              .join("\n");
            await this.insertMessage(
              conversationId,
              "tool",
              toolContent,
              { runtime: "pi", is_error: event.message.isError },
              event.message.toolName,
              event.message.toolCallId,
            );
          }
          break;
        }
      }
    };

    const runResult = await this.runner.run({
      systemPrompt,
      history: historyMessages,
      userPrompt: content,
      tools,
      preferStreaming: Boolean(emit),
      signal,
      onEvent: handleEvent,
    });

    if (runResult.model) {
      model = runResult.model;
    }

    if (runResult.timedOut) {
      const answer = "本次分析任务执行时间已超过 1 小时上限，已安全停止。请缩小文章范围或拆分要求后重试。";
      await this.insertMessage(conversationId, "assistant", answer, {
        report_id: activeReportId,
        report_title: activeReportTitle,
        tool_events: toolEvents,
        process,
        model,
        runtime: "pi",
      });
      await this.db.query(
        "UPDATE agent_conversations SET updated_at=now() WHERE id=$1 AND tenant_id=$2 AND user_id=$3",
        [conversationId, scope.tenantId, scope.userId],
      );
      throw new ServiceUnavailableException(answer);
    }

    if (runResult.aborted) {
      const partial = runResult.finalAssistantMessage
        ? extractAssistantParts(runResult.finalAssistantMessage)
        : { text: null, reasoning: null, toolCalls: [] };
      const answer = partial.text ? `${partial.text}\n\n*（已手动停止生成）*` : "已停止生成。";
      await this.insertMessage(conversationId, "assistant", answer, {
        ...(partial.reasoning ? { reasoning_content: partial.reasoning } : {}),
        report_id: activeReportId,
        report_title: activeReportTitle,
        tool_events: toolEvents,
        process,
        model,
        runtime: "pi",
        aborted: true,
      });
      await this.db.query(
        "UPDATE agent_conversations SET updated_at=now() WHERE id=$1 AND tenant_id=$2 AND user_id=$3",
        [conversationId, scope.tenantId, scope.userId],
      );
      return this.getConversation(scope, conversationId);
    }

    if (runResult.errorMessage) {
      throw new ServiceUnavailableException(runResult.errorMessage);
    }

    const finalParts = runResult.finalAssistantMessage
      ? extractAssistantParts(runResult.finalAssistantMessage)
      : { text: null, reasoning: null, toolCalls: [] };
    const answer = finalParts.text || "已完成。";

    await this.insertMessage(conversationId, "assistant", answer, {
      ...(finalParts.reasoning ? { reasoning_content: finalParts.reasoning } : {}),
      report_id: activeReportId,
      report_title: activeReportTitle,
      tool_events: toolEvents,
      process,
      model,
      runtime: "pi",
    });
    await this.db.query(
      "UPDATE agent_conversations SET updated_at=now() WHERE id=$1 AND tenant_id=$2 AND user_id=$3",
      [conversationId, scope.tenantId, scope.userId],
    );
    return this.getConversation(scope, conversationId);
  }

  private async insertMessage(
    conversationId: string,
    role: StoredMessage["role"],
    content: string,
    metadata: Record<string, unknown> = {},
    toolName?: string,
    toolCallId?: string,
  ) {
    await this.db.query(
      `INSERT INTO agent_messages(id,conversation_id,role,content,tool_name,tool_call_id,metadata)
       VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,
      [
        createId("msg"),
        conversationId,
        role,
        content,
        toolName ?? null,
        toolCallId ?? null,
        JSON.stringify(metadata),
      ],
    );
  }
}

function buildSystemPrompt(params: {
  currentTimeLabel: string;
  canWriteReports: boolean;
  activeReport: { id: string; title: string } | null;
  customReportPrompts?: Partial<Record<ReportType, string>>;
  reportPromptProfiles?: ReportPromptProfile[];
}): string {
  const skillHints = BUILTIN_AGENT_SKILLS.map(
    (skill) => `- \`${skill.relativePath}\`：${skill.summary}`,
  ).join("\n");
  const activeReportHint = params.activeReport
    ? `当前会话已关联报告：\`${params.activeReport.id}\`（《${params.activeReport.title}》）。`
    : "当前会话尚未关联报告。";
  const profileNames = (params.reportPromptProfiles ?? []).map((item) => item.name).filter(Boolean);
  const customizedTypes = REPORT_TYPES.filter((type) => Boolean(params.customReportPrompts?.[type]?.trim()));
  const customPromptHint = profileNames.length
    ? `\n- 工作空间自定义报告提示词：已配置「${profileNames.slice(0, 6).join("、")}${profileNames.length > 6 ? "等" : ""}」（详见 \`skills/report-writing/SKILL.md\`）。`
    : customizedTypes.length
      ? `\n- 工作空间自定义报告提示词：已为${customizedTypes.map((type) => REPORT_TYPE_LABELS[type]).join("、")}配置专属侧重方向（详见 \`skills/report-writing/SKILL.md\`）。`
      : "";

  return `你是“Wec-Work”市场情报分析 Agent，运行在隔离会话工作区中，使用最小系统工具完成情报检索、交叉分析与研报撰写/修订。

运行时上下文：
- 当前时间（Asia/Shanghai）：${params.currentTimeLabel}
- 报告写入权限：${params.canWriteReports ? "可创建与更新报告" : "只读（禁止创建/更新报告，仅支持检索问答）"}
- ${activeReportHint}${customPromptHint}

事实底线：
- 只能依据 \`intel\` 命令查到的已入库数据和工作区文件内容陈述事实，严禁编造文章、数字、公司动作或来源链接。
- 重要结论附 Markdown 来源链接，清楚区分客观事实与分析判断。查无文章时如实说明。

最小系统工具与工作区：
- 工具：\`read\`（分页读文件）、\`write\`（写入 \`reports/\` 或 \`scratch/\`）、\`edit\`（精准局部替换）、\`bash\`（执行 \`intel\` 域命令与安全文本统计管道）、\`grep\`（检索工作区）、\`ls\`（浏览目录）。
- 目录：\`skills/\`（只读手册）、\`meta/\`（分组/公众号快照）、\`articles/\`（物化文章与 \`index.jsonl\`）、\`reports/\`（可写研报草稿与拉取副本）、\`scratch/\`（可写草稿）。

操作手册（按需用 \`read\` 读取后执行）：
${skillHints}

核心习惯：
1. 涉及分组/公众号名称时先 \`bash("intel groups")\` / \`bash("intel sources ...")\` 获取真实 ID，不得猜 ID。
2. 新建报告：先检索文章，用 \`write\` 写入 \`reports/draft.md\`，再执行 \`intel reports create\` 保存到报告中心。
3. 微调存量报告：先 \`intel reports pull <id>\` 拉取到 \`reports/<id>.md\`，优先用 \`edit\` 做精准局部修改，再用 \`intel reports update\` 保存新版本，勿整篇重写。
4. 报告保存完成后，回复保持简洁，告知可在右侧画布预览、下载或继续对话微调。`;
}

function storedToPiMessage(message: StoredMessage): AgentMessage {
  const timestamp = Date.parse(message.created_at) || Date.now();
  if (message.role === "tool") {
    return {
      role: "toolResult",
      toolCallId: message.tool_call_id || `legacy_${message.id}`,
      toolName: message.tool_name || "tool",
      content: [{ type: "text", text: message.content }],
      isError: false,
      timestamp,
    };
  }
  if (message.role === "assistant") {
    const blocks: AssistantMessage["content"] = [];
    if (message.metadata?.reasoning_content) {
      blocks.push({ type: "thinking", thinking: message.metadata.reasoning_content });
    }
    if (message.content) {
      blocks.push({ type: "text", text: message.content });
    }
    const storedCalls = message.metadata?.tool_calls ?? [];
    for (const call of storedCalls) {
      let parsedArgs: JsonObject = {};
      try {
        const parsed = JSON.parse(call.function.arguments || "{}") as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          parsedArgs = parsed as JsonObject;
        }
      } catch {
        parsedArgs = {};
      }
      blocks.push({
        type: "toolCall",
        id: call.id,
        name: call.function.name,
        arguments: parsedArgs,
      });
    }
    return {
      role: "assistant",
      content: blocks,
      api: "openai-completions",
      provider: "openai-compatible",
      model: message.metadata?.model || "history",
      usage: { ...EMPTY_USAGE, cost: { ...EMPTY_USAGE.cost } },
      stopReason: storedCalls.length ? "toolUse" : "stop",
      timestamp,
    };
  }
  return {
    role: "user",
    content: message.content,
    timestamp,
  };
}

function extractAssistantParts(message: AssistantMessage): {
  text: string | null;
  reasoning: string | null;
  toolCalls: ToolCall[];
} {
  const textParts: string[] = [];
  const reasoningParts: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (const block of message.content) {
    if (block.type === "text" && block.text) textParts.push(block.text);
    if (block.type === "thinking" && block.thinking) reasoningParts.push(block.thinking);
    if (block.type === "toolCall") toolCalls.push(block);
  }
  return {
    text: textParts.join("\n").trim() || null,
    reasoning: reasoningParts.join("\n").trim() || null,
    toolCalls,
  };
}

function toStoredToolCall(call: ToolCall): LlmToolCall {
  return {
    id: call.id,
    type: "function",
    function: {
      name: call.name,
      arguments: JSON.stringify(call.arguments ?? {}),
    },
  };
}

function extractToolResultText(result: AgentToolResult | undefined): string {
  if (!result || !Array.isArray(result.content)) return "";
  return result.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .filter(Boolean)
    .join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function distinctText(values: Array<string | null | undefined>) {
  return values
    .map((value) => value?.trim())
    .filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index);
}

function currentTime() {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    dateStyle: "full",
    timeStyle: "long",
  }).format(new Date());
}

function safeEmit(emit: ProgressEmitter | undefined, event: AgentProgressEvent) {
  try {
    emit?.(event);
  } catch {
    /* A disconnected stream must not interrupt persistence. */
  }
}
