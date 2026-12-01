import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import { LlmChatMessage, LlmService, LlmToolCall } from "../llm/llm.service";
import { ReportsService } from "../reports/reports.service";
import { AgentToolScope, AgentToolsService } from "./agent-tools.service";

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
  };
  created_at: string;
}

interface ToolEvent {
  callId?: string;
  name: string;
  ok: boolean;
  label: string;
  input?: Record<string, unknown>;
  summary?: string;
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
  | { type: "tool_result"; callId: string; name: string; label: string; ok: boolean; summary: string };

type ProgressEmitter = (event: AgentProgressEvent) => void;

const SYSTEM_PROMPT = `你是“Wec-Work”市场情报分析 Agent。当前日期与时间会由系统另行提供。
你只能依据工具查到的数据库内容陈述事实，不得编造文章、数字或来源。

工作规则：
1. 用户提到分组或公众号名称时，先用 list_groups/list_sources 解析为 ID；不得猜 ID。
2. 用户要求日报、周报或定制报告时，必须先用 search_articles 按准确范围检索，然后生成完整 Markdown，并调用 create_report 保存。日报默认当天 00:00 至当前时间，周报默认本周一 00:00 至当前时间；若用户明确日期则以用户要求为准。没有文章也要如实说明。
3. 报告需包含标题、统计口径、核心摘要、主题/公司与行业动态、关键信号、风险与不确定性、后续跟踪、文章索引。重要结论附 Markdown 来源链接，并清楚区分事实与判断。
4. 用户要求编辑或微调报告时，先用 get_report 读取原稿；若目标不明确可用 list_reports 定位。保留未要求修改的部分，完成后必须调用 update_report 保存新版本。
5. create_report/update_report 的 contentMarkdown 必须是完整正文，不能是补丁。最终答复简洁说明已完成，并告知可以在右侧预览和下载、通过继续对话微调。
6. 普通检索问答可直接回答，但要附来源链接。工具报错时解释可执行的下一步。`;

@Injectable()
export class AgentService {
  private readonly activeConversations = new Set<string>();

  constructor(
    private readonly db: PostgresService,
    private readonly llm: LlmService,
    private readonly tools: AgentToolsService,
    private readonly reports: ReportsService,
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
      try { activeReport = await this.reports.getReport(scope.tenantId, reportId); } catch { activeReport = null; }
    }
    return { ...conversation.rows[0], messages: messages.rows, active_report: activeReport };
  }

  async deleteConversation(scope: AgentActorScope, id: string) {
    const result = await this.db.query(
      "DELETE FROM agent_conversations WHERE id=$1 AND tenant_id=$2 AND user_id=$3 RETURNING id",
      [id, scope.tenantId, scope.userId],
    );
    if (!result.rowCount) throw new NotFoundException("对话不存在");
    return { deleted: true };
  }

  async sendMessage(scope: AgentActorScope, conversationId: string, content: string, emit?: ProgressEmitter) {
    const nextContent = content.trim();
    if (!nextContent) throw new BadRequestException("消息内容不能为空");
    return this.withConversationLock(conversationId, () => this.run(scope, conversationId, nextContent, emit));
  }

  async retryMessage(scope: AgentActorScope, conversationId: string, messageId: string, emit?: ProgressEmitter) {
    return this.withConversationLock(conversationId, async () => {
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
      return this.run(scope, conversationId, userMessage.rows[0].content, emit);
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
    return this.withConversationLock(conversationId, async () => {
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
      return this.run(scope, conversationId, nextContent, emit);
    });
  }

  private async withConversationLock<T>(conversationId: string, action: () => Promise<T>) {
    if (this.activeConversations.has(conversationId)) throw new ConflictException("该对话正在生成回复，请稍候");
    this.activeConversations.add(conversationId);
    try {
      return await action();
    } finally {
      this.activeConversations.delete(conversationId);
    }
  }

  private async run(scope: AgentActorScope, conversationId: string, content: string, emit?: ProgressEmitter) {
    const toolEvents: ToolEvent[] = [];
    const process: AgentProcess = { statuses: [], thoughts: [], tools: toolEvents };
    const updateStatus = (message: string) => {
      if (process.statuses.at(-1) !== message) process.statuses.push(message);
      safeEmit(emit, { type: "status", message });
    };
    updateStatus("正在读取对话上下文");
    const before = await this.getConversation(scope, conversationId);
    const isFirstMessage = !before.messages.some((message) => message.role === "user");
    await this.insertMessage(conversationId, "user", content);
    if (isFirstMessage) {
      await this.db.query(
        "UPDATE agent_conversations SET title=$2,updated_at=now() WHERE id=$1 AND tenant_id=$3 AND user_id=$4",
        [conversationId, content.replace(/\s+/g, " ").slice(0, 42), scope.tenantId, scope.userId],
      );
    }

    const stored = await this.db.query<StoredMessage>(
      `SELECT id,role,content,tool_name,tool_call_id,metadata,created_at FROM (
         SELECT * FROM agent_messages WHERE conversation_id=$1 ORDER BY message_order DESC LIMIT 80
       ) recent ORDER BY message_order`,
      [conversationId],
    );
    const messages: LlmChatMessage[] = [
      { role: "system", content: `${SYSTEM_PROMPT}\n当前时间（Asia/Shanghai）：${currentTime()}` },
      ...stored.rows.map((message) => this.toLlmMessage(message)),
    ];
    let activeReportId: string | undefined;
    let activeReportTitle: string | undefined;
    let model = "";
    const toolScope: AgentToolScope = {
      tenantId: scope.tenantId,
      userId: scope.userId,
      canWriteReports: scope.canWriteReports,
    };

    for (let turn = 0; turn < 8; turn += 1) {
      safeEmit(emit, { type: "assistant_start", turn });
      updateStatus(turn === 0 ? "正在理解需求并规划检索步骤" : "正在结合工具结果继续分析");
      const completion = emit
        ? await this.llm.chatStream(messages, this.tools.definitions, (delta) => {
            safeEmit(emit, { type: "assistant_delta", delta });
          }, (delta) => {
            safeEmit(emit, { type: "assistant_reasoning_delta", delta });
          })
        : await this.llm.chat(messages, this.tools.definitions);
      model = completion.model;
      const thought = distinctText([
        completion.reasoning,
        completion.toolCalls.length ? completion.content : null,
      ]).join("\n\n");
      if (thought) process.thoughts.push({ turn, content: thought });
      if (!completion.toolCalls.length) {
        const answer = completion.content || "已完成。";
        await this.insertMessage(conversationId, "assistant", answer, {
          reasoning_content: completion.reasoning,
          report_id: activeReportId,
          report_title: activeReportTitle,
          tool_events: toolEvents,
          process,
          model,
        });
        await this.db.query(
          "UPDATE agent_conversations SET updated_at=now() WHERE id=$1 AND tenant_id=$2 AND user_id=$3",
          [conversationId, scope.tenantId, scope.userId],
        );
        return this.getConversation(scope, conversationId);
      }

      const assistantMessage: LlmChatMessage = {
        role: "assistant",
        content: completion.content,
        ...(completion.reasoning ? { reasoning_content: completion.reasoning } : {}),
        tool_calls: completion.toolCalls,
      };
      messages.push(assistantMessage);
      await this.insertMessage(conversationId, "assistant", completion.content ?? "", {
        tool_calls: completion.toolCalls,
        reasoning_content: completion.reasoning,
      });

      for (const call of completion.toolCalls) {
        let result: unknown;
        let ok = true;
        let args: Record<string, unknown> = {};
        let publicInput: Record<string, unknown> = {};
        const label = toolLabel(call.function.name);
        try {
          args = parseArguments(call.function.arguments);
          publicInput = publicToolInput(call.function.name, args);
          safeEmit(emit, {
            type: "tool_start",
            callId: call.id,
            name: call.function.name,
            label,
            input: publicInput,
          });
          result = await this.tools.execute(call.function.name, args, completion.model, toolScope);
          const candidate = result as { id?: string; report_id?: string };
          if (call.function.name === "create_report" || call.function.name === "update_report") {
            activeReportId = candidate.id ?? candidate.report_id;
            activeReportTitle = typeof (result as { title?: unknown }).title === "string"
              ? (result as { title: string }).title
              : activeReportTitle;
          }
        } catch (error) {
          ok = false;
          result = { error: error instanceof Error ? error.message : String(error) };
        }
        const toolContent = JSON.stringify(result);
        const summary = toolResultSummary(call.function.name, result, ok);
        const event = { callId: call.id, name: call.function.name, ok, label, input: publicInput, summary };
        toolEvents.push(event);
        safeEmit(emit, {
          type: "tool_result",
          callId: call.id,
          name: call.function.name,
          label,
          ok,
          summary,
        });
        messages.push({ role: "tool", content: toolContent, tool_call_id: call.id, name: call.function.name });
        await this.insertMessage(conversationId, "tool", toolContent, {}, call.function.name, call.id);
      }
    }

    const answer = "这次任务需要的工具步骤过多，已安全停止。请缩小文章范围或拆分要求后重试。";
    await this.insertMessage(conversationId, "assistant", answer, { tool_events: toolEvents, process, model });
    throw new ServiceUnavailableException(answer);
  }

  private toLlmMessage(message: StoredMessage): LlmChatMessage {
    if (message.role === "tool") {
      return { role: "tool", content: message.content, name: message.tool_name, tool_call_id: message.tool_call_id };
    }
    if (message.role === "assistant" && message.metadata?.tool_calls?.length) {
      return {
        role: "assistant",
        content: message.content || null,
        ...(message.metadata.reasoning_content
          ? { reasoning_content: message.metadata.reasoning_content }
          : {}),
        tool_calls: message.metadata.tool_calls,
      };
    }
    return {
      role: message.role,
      content: message.content,
      ...(message.role === "assistant" && message.metadata?.reasoning_content
        ? { reasoning_content: message.metadata.reasoning_content }
        : {}),
    };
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
      [createId("msg"), conversationId, role, content, toolName ?? null, toolCallId ?? null,
        JSON.stringify(metadata)],
    );
  }
}

function parseArguments(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || "{}");
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error("工具参数不是有效的 JSON 对象");
  }
}

function distinctText(values: Array<string | null | undefined>) {
  return values.map((value) => value?.trim()).filter((value, index, all): value is string =>
    Boolean(value) && all.indexOf(value) === index);
}

function toolLabel(name: string) {
  const labels: Record<string, string> = {
    list_groups: "查询分组",
    list_sources: "查询公众号",
    search_articles: "检索文章",
    get_article: "读取文章",
    list_reports: "查询报告",
    get_report: "读取报告",
    create_report: "保存报告",
    update_report: "更新报告",
  };
  return labels[name] ?? name;
}

function currentTime() {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    dateStyle: "full",
    timeStyle: "long",
  }).format(new Date());
}

function safeEmit(emit: ProgressEmitter | undefined, event: AgentProgressEvent) {
  try { emit?.(event); } catch { /* A disconnected stream must not interrupt persistence. */ }
}

function publicToolInput(name: string, input: Record<string, unknown>) {
  const allowed: Record<string, string[]> = {
    list_groups: [],
    list_sources: ["groupIds", "name"],
    search_articles: ["groupIds", "sourceIds", "publishedAfter", "publishedBefore", "keyword", "limit"],
    get_article: ["articleId"],
    list_reports: ["limit"],
    get_report: ["reportId"],
    create_report: ["title", "reportType", "documentIds"],
    update_report: ["reportId", "title", "editInstruction"],
  };
  return Object.fromEntries((allowed[name] ?? []).filter((key) => input[key] !== undefined)
    .map((key) => [key, input[key]]));
}

function toolResultSummary(name: string, result: unknown, ok: boolean) {
  if (!ok) return `执行失败：${String((result as { error?: unknown })?.error ?? "未知错误").slice(0, 160)}`;
  const value = result as Record<string, unknown>;
  if (name === "list_groups") return `找到 ${arrayLength(value.groups)} 个分组`;
  if (name === "list_sources") return `找到 ${arrayLength(value.sources)} 个公众号`;
  if (name === "search_articles") return `找到 ${Number(value.count ?? arrayLength(value.articles))} 篇文章`;
  if (name === "get_article") return `已读取《${String(value.title ?? "文章").slice(0, 80)}》`;
  if (name === "list_reports") return `找到 ${arrayLength(value.reports)} 份报告`;
  if (name === "get_report") return `已读取《${String(value.title ?? "报告").slice(0, 80)}》`;
  if (name === "create_report") return `已保存《${String(value.title ?? "报告").slice(0, 80)}》`;
  if (name === "update_report") return `已更新《${String(value.title ?? "报告").slice(0, 80)}》`;
  return "执行完成";
}

function arrayLength(value: unknown) {
  return Array.isArray(value) ? value.length : 0;
}
