import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { DateTime } from "luxon";
import { ReportAgentService } from "../agent/report-agent.service";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import { DocumentsService } from "../documents/documents.service";
import { SettingsService } from "../settings/settings.service";
import { DEFAULT_TENANT_ID } from "../tenants/tenant.types";
import { DeliveryService } from "./delivery.service";
import { LlmService } from "./llm.service";
import { renderReportPromptTemplate, ReportPromptMode } from "./report-prompt-templates";
import { normalizeReportDocument } from "./report-document";
import {
  formatPeriodScopeLabel,
  formatReportTitleDate,
  inferDefaultPeriodScope,
  normalizePeriodScope,
  resolveReportPeriodWindow,
} from "./report-period";
import {
  CreateReportPromptProfileDto,
  CreateReportPromptTemplateDto,
  CreateReportScheduleDto,
  GenerateReportDto,
  UpdateReportContentDto,
  UpdateReportPromptProfileDto,
  UpdateReportPromptsDto,
  UpdateReportPromptTemplateDto,
  UpdateReportScheduleDto,
} from "./reports.dto";
import {
  buildDefaultReportSystemPrompt,
  normalizeCustomSystemPrompt,
  REPORT_TYPE_LABELS,
  REPORT_TYPES,
  ReportPeriodScope,
  ReportType,
} from "./reports.types";

interface ProfilePrimaryScheduleRow {
  channels: string[] | null;
  recipients: string[] | null;
  period_scope?: string | null;
  report_type?: string | null;
  send_time?: string | null;
  week_day?: number | null;
  month_day?: number | null;
  quarter_month?: number | null;
  year_month?: number | null;
}

export type ReportRunDeliveryReason = "no_channels" | "missing_send_permission";

export interface ReportRunDeliveryInfo {
  requested: boolean;
  channels: string[];
  recipients: string[];
  reason?: ReportRunDeliveryReason;
}

interface GenerateOptions {
  tenantId: string;
  createdByUserId?: string | null;
  reportType: ReportType;
  periodScope?: ReportPeriodScope;
  groupIds: string[];
  promptId?: string | null;
  promptMode?: ReportPromptMode;
  systemPrompt?: string | null;
  scheduleId?: string;
  periodKey?: string;
  timezone?: string;
  send?: boolean;
  channels?: string[];
  recipients?: string[];
  async?: boolean;
}

@Injectable()
export class ReportsService implements OnModuleInit {
  private readonly logger = new Logger(ReportsService.name);
  private activeGenerations = 0;
  private readonly maxConcurrentGenerations = Math.max(Number(process.env.REPORT_MAX_CONCURRENCY ?? 2), 1);

  constructor(
    private readonly db: PostgresService,
    private readonly documents: DocumentsService,
    private readonly llm: LlmService,
    private readonly delivery: DeliveryService,
    private readonly settings: SettingsService,
    @Optional()
    @Inject(forwardRef(() => ReportAgentService))
    private readonly reportAgent?: ReportAgentService,
  ) {}

  async onModuleInit() {
    if (process.env.JEST_WORKER_ID) return;
    try {
      const res = await this.db.query(
        `UPDATE reports
         SET status = 'failed',
             error = '服务重启导致报告生成中断，请重新生成',
             content_markdown = CASE WHEN btrim(content_markdown) = '' THEN '报告生成因服务重启而中断，请重新生成。' ELSE content_markdown END,
             updated_at = now()
         WHERE status = 'pending'`,
      );
      if (res.rowCount) {
        this.logger.warn(`Recovered ${res.rowCount} interrupted pending report generation(s)`);
      }
    } catch (error) {
      this.logger.warn(
        `Failed to recover pending reports on startup: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  getReportPrompts(tenantId = DEFAULT_TENANT_ID) {
    return this.settings.getTenantReportPrompts(tenantId);
  }

  updateReportPrompts(tenantId: string, dto: UpdateReportPromptsDto, updatedByUserId?: string) {
    return this.settings.updateTenantReportPrompts(tenantId, dto, updatedByUserId);
  }

  async createReportPromptProfile(
    tenantId: string,
    dto: CreateReportPromptProfileDto,
    updatedByUserId?: string,
  ) {
    if (dto.groupIds?.length) {
      await this.assertGroupsBelongToTenant(tenantId, dto.groupIds);
    }
    return this.settings.createTenantReportPromptProfile(tenantId, dto, updatedByUserId);
  }

  async updateReportPromptProfile(
    tenantId: string,
    profileId: string,
    dto: UpdateReportPromptProfileDto,
    updatedByUserId?: string,
  ) {
    if (dto.groupIds?.length) {
      await this.assertGroupsBelongToTenant(tenantId, dto.groupIds);
    }
    return this.settings.updateTenantReportPromptProfile(tenantId, profileId, dto, updatedByUserId);
  }

  deleteReportPromptProfile(
    tenantId: string,
    profileId: string,
    updatedByUserId?: string,
  ) {
    return this.settings.deleteTenantReportPromptProfile(tenantId, profileId, updatedByUserId);
  }

  createReportPromptTemplate(
    tenantId: string,
    dto: CreateReportPromptTemplateDto,
    updatedByUserId?: string,
  ) {
    return this.settings.createTenantReportPromptTemplate(tenantId, dto, updatedByUserId);
  }

  updateReportPromptTemplate(
    tenantId: string,
    templateId: string,
    dto: UpdateReportPromptTemplateDto,
    updatedByUserId?: string,
  ) {
    return this.settings.updateTenantReportPromptTemplate(tenantId, templateId, dto, updatedByUserId);
  }

  deleteReportPromptTemplate(
    tenantId: string,
    templateId: string,
    updatedByUserId?: string,
  ) {
    return this.settings.deleteTenantReportPromptTemplate(tenantId, templateId, updatedByUserId);
  }

  async listSchedules(tenantId = DEFAULT_TENANT_ID) {
    return (
      await this.db.query(
        "SELECT * FROM report_schedules WHERE tenant_id = $1 ORDER BY created_at",
        [tenantId],
      )
    ).rows;
  }

  async createSchedule(tenantId: string, dto: CreateReportScheduleDto, createdByUserId?: string) {
    if (dto.groupIds?.length) {
      await this.assertGroupsBelongToTenant(tenantId, dto.groupIds);
    }
    const promptId = dto.promptId?.trim() || "";
    if (!promptId) {
      throw new BadRequestException("创建定时推送计划前，请先选择关联的报告方案");
    }
    const profileName = await this.assertPromptProfileBelongsToTenant(tenantId, promptId);
    const scheduleName = dto.name?.trim() || profileName || `${REPORT_TYPE_LABELS[dto.reportType]}定时推送`;
    const weekDay = dto.weekDay ?? 5;
    const monthDay = dto.monthDay ?? 31;
    const quarterMonth = dto.quarterMonth ?? 3;
    const yearMonth = dto.yearMonth ?? 12;
    const periodScope =
      dto.periodScope ??
      inferDefaultPeriodScope({
        reportType: dto.reportType,
        sendTime: dto.sendTime,
        weekDay,
        monthDay,
        quarterMonth,
        yearMonth,
      });
    const result = await this.db.query(
      `INSERT INTO report_schedules(
         id, tenant_id, created_by_user_id, name, report_type, group_ids, timezone,
         send_time, week_day, month_day, quarter_month, year_month, period_scope, channels, recipients, prompt_id, system_prompt, enabled
       )
       VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17,$18) RETURNING *`,
      [
        createId("sch"),
        tenantId,
        createdByUserId ?? null,
        scheduleName,
        dto.reportType,
        JSON.stringify(dto.groupIds ?? []),
        dto.timezone ?? "Asia/Shanghai",
        dto.sendTime,
        weekDay,
        monthDay,
        quarterMonth,
        yearMonth,
        periodScope,
        JSON.stringify(dto.channels),
        JSON.stringify(dto.recipients ?? []),
        promptId,
        normalizeCustomSystemPrompt(dto.systemPrompt),
        dto.enabled ?? true,
      ],
    );
    return result.rows[0];
  }

  async updateSchedule(tenantId: string, id: string, dto: UpdateReportScheduleDto) {
    if (dto.groupIds?.length) {
      await this.assertGroupsBelongToTenant(tenantId, dto.groupIds);
    }
    const shouldUpdatePromptId = dto.promptId !== undefined;
    const normalizedPromptId = shouldUpdatePromptId ? dto.promptId?.trim() || "" : null;
    let profileName: string | null = null;
    if (shouldUpdatePromptId) {
      if (!normalizedPromptId) {
        throw new BadRequestException("定时推送计划必须关联到具体的报告方案");
      }
      profileName = await this.assertPromptProfileBelongsToTenant(tenantId, normalizedPromptId);
    }
    const scheduleName = dto.name?.trim() || profileName || `${REPORT_TYPE_LABELS[dto.reportType]}定时推送`;
    const shouldUpdatePrompt = dto.systemPrompt !== undefined;
    const shouldUpdatePeriodScope = dto.periodScope !== undefined;
    const result = await this.db.query(
      `UPDATE report_schedules
       SET name=$3, report_type=$4, group_ids=$5::jsonb, timezone=$6, send_time=$7,
           week_day=$8, month_day=$9, quarter_month=$10, year_month=$11,
           channels=$12::jsonb, recipients=$13::jsonb, enabled=$14,
           prompt_id = CASE WHEN $15::boolean THEN $16 ELSE prompt_id END,
           system_prompt = CASE WHEN $17::boolean THEN $18 ELSE system_prompt END,
           period_scope = CASE WHEN $19::boolean THEN $20 ELSE period_scope END,
           updated_at=now()
       WHERE id=$1 AND tenant_id=$2 RETURNING *`,
      [
        id,
        tenantId,
        scheduleName,
        dto.reportType,
        JSON.stringify(dto.groupIds ?? []),
        dto.timezone ?? "Asia/Shanghai",
        dto.sendTime,
        dto.weekDay ?? 5,
        dto.monthDay ?? 31,
        dto.quarterMonth ?? 3,
        dto.yearMonth ?? 12,
        JSON.stringify(dto.channels),
        JSON.stringify(dto.recipients ?? []),
        dto.enabled ?? true,
        shouldUpdatePromptId,
        normalizedPromptId,
        shouldUpdatePrompt,
        shouldUpdatePrompt ? normalizeCustomSystemPrompt(dto.systemPrompt) : null,
        shouldUpdatePeriodScope,
        shouldUpdatePeriodScope ? dto.periodScope : null,
      ],
    );
    if (!result.rowCount) throw new NotFoundException("报告计划不存在");
    return result.rows[0];
  }

  async deleteSchedule(tenantId: string, id: string) {
    const result = await this.db.query(
      "DELETE FROM report_schedules WHERE id=$1 AND tenant_id=$2 RETURNING id",
      [id, tenantId],
    );
    if (!result.rowCount) throw new NotFoundException("报告计划不存在");
    return { deleted: true };
  }

  async listReports(tenantId = DEFAULT_TENANT_ID, limit = 50) {
    const result = await this.db.query(
      `SELECT r.*, s.name AS schedule_name,
         COALESCE((SELECT json_agg(d ORDER BY d.created_at) FROM report_deliveries d WHERE d.report_id=r.id),'[]') AS deliveries
       FROM reports r
       LEFT JOIN report_schedules s ON s.id=r.schedule_id AND s.tenant_id=r.tenant_id
       WHERE r.tenant_id = $1
       ORDER BY r.created_at DESC LIMIT $2`,
      [tenantId, Math.min(Math.max(limit, 1), 200)],
    );
    return { items: result.rows };
  }

  async getReport(tenantId: string, id: string) {
    const result = await this.db.query(
      `SELECT r.*,
         COALESCE((SELECT json_agg(d ORDER BY d.created_at) FROM report_deliveries d WHERE d.report_id=r.id),'[]') AS deliveries
       FROM reports r
       WHERE r.id=$1 AND r.tenant_id=$2`,
      [id, tenantId],
    );
    if (!result.rowCount) throw new NotFoundException("报告不存在");
    return result.rows[0];
  }

  async deleteReport(tenantId: string, id: string) {
    const result = await this.db.query<{ id: string; title: string }>(
      "DELETE FROM reports WHERE id=$1 AND tenant_id=$2 RETURNING id,title",
      [id, tenantId],
    );
    if (!result.rowCount) throw new NotFoundException("报告不存在");
    return { deleted: true, ...result.rows[0] };
  }

  async createAgentReport(
    tenantId: string,
    input: {
      title?: string;
      reportType: ReportType;
      contentMarkdown: string;
      documentIds?: string[];
      model?: string;
      createdByUserId?: string | null;
    },
  ) {
    const normalized = normalizeReportDocument({
      contentMarkdown: input.contentMarkdown,
      title: input.title,
    });
    const { title, contentMarkdown: content } = normalized;
    const documentIds = [...new Set(input.documentIds ?? [])].slice(0, 100);
    let documentCount = 0;
    let sourceCount = 0;
    if (documentIds.length) {
      const counts = await this.db.query<{ document_count: number; source_count: number }>(
        `SELECT count(d.id)::int AS document_count, count(DISTINCT d.source_id)::int AS source_count
         FROM documents d
         LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
         WHERE d.id = ANY($2::varchar[])
           AND (d.owner_tenant_id = $1 OR (d.owner_tenant_id IS NULL AND ts.id IS NOT NULL))
           AND NOT EXISTS (
             SELECT 1 FROM tenant_document_exclusions ex
             WHERE ex.tenant_id = $1 AND ex.document_id = d.id
           )`,
        [tenantId, documentIds],
      );
      documentCount = Number(counts.rows[0]?.document_count ?? 0);
      sourceCount = Number(counts.rows[0]?.source_count ?? 0);
    }
    const reportId = createId("rpt");
    const summaryMarkdown = await this.generateAiSummarySafely(title, content, input.reportType);
    await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO reports(id,tenant_id,created_by_user_id,report_type,period_key,title,summary_markdown,content_markdown,source_count,
           document_count,status,model,generated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'generated',$11,now())`,
        [
          reportId,
          tenantId,
          input.createdByUserId ?? null,
          input.reportType,
          `agent:${new Date().toISOString()}:${reportId}`,
          title,
          summaryMarkdown,
          content,
          sourceCount,
          documentCount,
          input.model ?? null,
        ],
      );
      await client.query(
        `INSERT INTO report_versions(id,report_id,version,title,content_markdown,edit_source)
         VALUES($1,$2,1,$3,$4,'agent')`,
        [createId("rv"), reportId, title, content],
      );
    });
    return this.getReport(tenantId, reportId);
  }

  async updateReport(
    tenantId: string,
    id: string,
    dto: UpdateReportContentDto,
    editSource: "manual" | "agent" = "manual",
  ) {
    if (!dto.contentMarkdown.trim()) throw new ConflictException("报告正文不能为空");
    const existingRes = await this.db.query<{
      title: string;
      content_markdown: string;
      summary_markdown: string | null;
      report_type: string;
      status: string;
    }>(
      "SELECT title,content_markdown,summary_markdown,report_type,status FROM reports WHERE id=$1 AND tenant_id=$2",
      [id, tenantId],
    );
    if (!existingRes.rowCount) throw new NotFoundException("报告不存在");
    const existing = existingRes.rows[0];
    if (existing.status === "pending") {
      throw new ConflictException("报告正在后台生成中，请稍候完成后再编辑");
    }

    const normalizedPreview = normalizeReportDocument({
      contentMarkdown: dto.contentMarkdown,
      title: dto.title,
      fallbackTitle: existing.title,
    });
    const explicitSummary = dto.summaryMarkdown !== undefined ? dto.summaryMarkdown.trim() : undefined;
    const contentChanged =
      normalizedPreview.contentMarkdown !== existing.content_markdown ||
      normalizedPreview.title !== existing.title;

    let nextSummary: string | null = existing.summary_markdown ?? null;
    if (explicitSummary !== undefined && explicitSummary.length > 0) {
      nextSummary = explicitSummary;
    } else if (explicitSummary === "" || contentChanged || !existing.summary_markdown?.trim()) {
      const refreshed = await this.generateAiSummarySafely(
        normalizedPreview.title,
        normalizedPreview.contentMarkdown,
        existing.report_type,
      );
      if (refreshed) {
        nextSummary = refreshed;
      } else if (explicitSummary === "") {
        nextSummary = null;
      }
    }

    await this.db.transaction(async (client) => {
      const current = await client.query<{ title: string; content_markdown: string; status: string }>(
        "SELECT title,content_markdown,status FROM reports WHERE id=$1 AND tenant_id=$2 FOR UPDATE",
        [id, tenantId],
      );
      if (!current.rowCount) throw new NotFoundException("报告不存在");
      if (current.rows[0].status === "pending") {
        throw new ConflictException("报告正在后台生成中，请稍候完成后再编辑");
      }
      const { title: nextTitle, contentMarkdown: content } = normalizeReportDocument({
        contentMarkdown: dto.contentMarkdown,
        title: dto.title,
        fallbackTitle: current.rows[0].title,
      });
      const version = await client.query<{ next_version: number }>(
        `SELECT COALESCE(max(version),0)::int + 1 AS next_version
         FROM report_versions WHERE report_id=$1`,
        [id],
      );
      const nextVersion = Number(version.rows[0]?.next_version ?? 1);
      if (nextVersion === 1) {
        await client.query(
          `INSERT INTO report_versions(id,report_id,version,title,content_markdown,edit_source)
           VALUES($1,$2,1,$3,$4,'generated')`,
          [createId("rv"), id, current.rows[0].title, current.rows[0].content_markdown],
        );
      }
      const savedVersion = nextVersion === 1 ? 2 : nextVersion;
      await client.query(
        `INSERT INTO report_versions(
           id,report_id,version,title,content_markdown,edit_source,edit_instruction
         ) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [createId("rv"), id, savedVersion, nextTitle, content, editSource, dto.editInstruction?.trim() || null],
      );
      await client.query(
        `UPDATE reports SET title=$3,content_markdown=$4,summary_markdown=$5,status='generated',error=NULL,
           updated_at=now() WHERE id=$1 AND tenant_id=$2`,
        [id, tenantId, nextTitle, content, nextSummary],
      );
    });
    return this.getReport(tenantId, id);
  }

  async listVersions(tenantId: string, id: string) {
    await this.getReport(tenantId, id);
    const result = await this.db.query(
      `SELECT id,report_id,version,title,content_markdown,edit_source,edit_instruction,created_at
       FROM report_versions WHERE report_id=$1 ORDER BY version DESC`,
      [id],
    );
    return { items: result.rows };
  }

  async generateManual(tenantId: string, dto: GenerateReportDto, createdByUserId?: string) {
    let resolvedOverridePrompt = dto.systemPrompt;
    if (dto.saveAsDefaultPrompt) {
      if (dto.promptConfig) {
        const updated = await this.settings.updateTenantReportPrompts(
          tenantId,
          { configs: { [dto.reportType]: dto.promptConfig } },
          createdByUserId,
        );
        if (!normalizeCustomSystemPrompt(resolvedOverridePrompt)) {
          resolvedOverridePrompt = updated.effective[dto.reportType];
        }
      } else if (dto.systemPrompt !== undefined) {
        await this.settings.updateTenantReportPrompts(
          tenantId,
          { [dto.reportType]: dto.systemPrompt },
          createdByUserId,
        );
      }
    } else if (
      !normalizeCustomSystemPrompt(resolvedOverridePrompt) &&
      dto.promptConfig?.mode === "template" &&
      dto.promptConfig.templateId
    ) {
      const current = await this.settings.getTenantReportPrompts(tenantId);
      const template = current.templates.find((item) => item.id === dto.promptConfig?.templateId);
      if (!template) {
        throw new BadRequestException("指定的提示词模板不存在");
      }
      resolvedOverridePrompt = renderReportPromptTemplate(
        template,
        dto.reportType,
        dto.promptConfig.templateValues,
      );
    }
    let effectiveGroupIds = dto.groupIds;
    if (effectiveGroupIds === undefined && dto.promptId?.trim() && typeof this.settings.getTenantReportPrompts === "function") {
      const current = await this.settings.getTenantReportPrompts(tenantId);
      const profile = (current.profiles ?? []).find((item) => item.id === dto.promptId?.trim());
      if (profile?.groupIds?.length) {
        effectiveGroupIds = profile.groupIds;
      }
    }
    return this.generate({
      tenantId,
      createdByUserId,
      reportType: dto.reportType,
      periodScope: dto.periodScope ?? "current",
      groupIds: effectiveGroupIds ?? [],
      promptId: dto.promptId ?? null,
      promptMode: dto.promptConfig?.mode,
      systemPrompt: resolvedOverridePrompt,
      // 通用手动生成入口只负责预览归档，不接收任何投递参数；自动投递仅由方案立即执行/定时计划/手动补发触发
      send: false,
      channels: [],
      recipients: [],
      async: Boolean(this.reportAgent),
    });
  }

  /**
   * 后台权威执行报告方案一次：
   * - 方案配置、统计范围、投递渠道与接收人全部由后台读取，不信任前端传入；
   * - 方案自身字段优先，存量方案缺省时回退到主定时计划（包括已暂停计划）；
   * - 配置了渠道且执行人有 reports:send 权限时，生成完成后自动投递一次；
   * - 无渠道或无投递权限时仅生成归档，并通过 delivery.reason 告知调用方。
   */
  async runReportProfileNow(
    tenantId: string,
    profileId: string,
    createdByUserId?: string,
    canSendReports = false,
  ): Promise<{ report: Awaited<ReturnType<ReportsService["generate"]>>; delivery: ReportRunDeliveryInfo }> {
    const configured = await this.settings.getTenantReportPrompts(tenantId);
    const profile = (configured.profiles ?? []).find((item) => item.id === profileId);
    if (!profile) throw new NotFoundException("报告方案不存在或不属于当前工作空间");

    const primaryScheduleRes = await this.db.query<ProfilePrimaryScheduleRow>(
      `SELECT channels, recipients, period_scope, report_type, send_time, week_day, month_day, quarter_month, year_month
       FROM report_schedules
       WHERE tenant_id=$1 AND prompt_id=$2
       ORDER BY created_at ASC
       LIMIT 1`,
      [tenantId, profileId],
    );
    const primarySchedule = primaryScheduleRes.rows[0] ?? null;

    const cleanList = (raw: string[] | null | undefined): string[] => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const item of raw ?? []) {
        const cleaned = typeof item === "string" ? item.trim() : "";
        if (!cleaned || seen.has(cleaned)) continue;
        seen.add(cleaned);
        out.push(cleaned);
      }
      return out;
    };
    const channels = cleanList(
      profile.deliveryChannels !== undefined ? profile.deliveryChannels : primarySchedule?.channels,
    );
    const recipients = cleanList(
      profile.deliveryRecipients !== undefined ? profile.deliveryRecipients : primarySchedule?.recipients,
    );
    const scheduleReportType = (REPORT_TYPES as readonly string[]).includes(primarySchedule?.report_type ?? "")
      ? (primarySchedule!.report_type as ReportType)
      : profile.reportType;
    const periodScope: ReportPeriodScope =
      profile.periodScope ??
      normalizePeriodScope(primarySchedule?.period_scope) ??
      inferDefaultPeriodScope({
        reportType: scheduleReportType,
        sendTime: primarySchedule?.send_time ?? "09:00",
        weekDay: primarySchedule?.week_day ?? 5,
        monthDay: primarySchedule?.month_day ?? 31,
        quarterMonth: primarySchedule?.quarter_month ?? 3,
        yearMonth: primarySchedule?.year_month ?? 12,
      });

    const hasChannels = channels.length > 0;
    const deliveryRequested = hasChannels && canSendReports;
    const reason: ReportRunDeliveryReason | undefined = deliveryRequested
      ? undefined
      : !hasChannels
        ? "no_channels"
        : "missing_send_permission";

    const report = await this.generate({
      tenantId,
      createdByUserId,
      reportType: profile.reportType,
      periodScope,
      groupIds: profile.groupIds ?? [],
      promptId: profile.id,
      send: deliveryRequested,
      channels: deliveryRequested ? channels : [],
      recipients: deliveryRequested ? recipients : [],
      async: Boolean(this.reportAgent),
    });
    return {
      report,
      delivery: {
        requested: deliveryRequested,
        channels: deliveryRequested ? channels : [],
        recipients: deliveryRequested ? recipients : [],
        ...(reason ? { reason } : {}),
      },
    };
  }

  async generate(options: GenerateOptions) {
    if (this.activeGenerations >= this.maxConcurrentGenerations) {
      throw new ServiceUnavailableException("报告生成任务繁忙，请稍后重试");
    }
    if (this.reportAgent) {
      return this.generateWithAgent(options);
    }
    this.activeGenerations += 1;
    try {
      return await this.generateReport(options);
    } finally {
      this.activeGenerations -= 1;
    }
  }

  private async generateWithAgent(options: GenerateOptions) {
    const tenantId = options.tenantId || DEFAULT_TENANT_ID;
    const zone = options.timezone ?? "Asia/Shanghai";
    const now = DateTime.now().setZone(zone);
    const periodScope = options.periodScope ?? "current";
    const window = resolveReportPeriodWindow(options.reportType, now, periodScope);
    const periodKey = options.periodKey ?? `manual:${options.reportType}:${now.toFormat("yyyy-LL-dd-HHmmss")}`;

    if (options.scheduleId) {
      const exists = await this.db.query<{ id: string }>(
        "SELECT id FROM reports WHERE schedule_id=$1 AND period_key=$2 AND tenant_id=$3",
        [options.scheduleId, periodKey, tenantId],
      );
      if (exists.rowCount) return this.getReport(tenantId, exists.rows[0].id);
    }

    const reportId = createId("rpt");
    const reportLabel = REPORT_TYPE_LABELS[options.reportType];
    const titleDate = formatReportTitleDate(options.reportType, window);
    const defaultTitle = `${titleDate} 市场情报${reportLabel}`;
    const llmConfig = await this.settings.get("llm");

    const resolvedPromptMeta = await this.resolveSystemPrompt(
      tenantId,
      options.reportType,
      options.promptId,
      options.systemPrompt,
      options.promptMode,
    );
    const effectiveDefaultTitle = resolvedPromptMeta.promptName
      ? `${titleDate} ${resolvedPromptMeta.promptName}`
      : defaultTitle;
    const llmSystemPrompt =
      resolvedPromptMeta.mode === "fulltext"
        ? `${resolvedPromptMeta.systemPrompt}\n\n报告周期：${reportLabel}`
        : resolvedPromptMeta.systemPrompt;

    const groupNames = await this.resolveGroupNames(tenantId, options.groupIds);

    try {
      await this.db.query(
        `INSERT INTO reports(id,tenant_id,created_by_user_id,schedule_id,report_type,period_key,title,content_markdown,source_count,
           document_count,status,model,error,prompt_id,prompt_name,system_prompt,generated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'',0,0,'pending','agent',NULL,$8,$9,$10,NULL)`,
        [
          reportId,
          tenantId,
          options.createdByUserId ?? null,
          options.scheduleId ?? null,
          options.reportType,
          periodKey,
          effectiveDefaultTitle,
          resolvedPromptMeta.promptId,
          resolvedPromptMeta.promptName,
          resolvedPromptMeta.systemPrompt,
        ],
      );
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new ConflictException("该周期报告已生成");
      throw error;
    }

    const runJob = async () => {
      try {
        const result = await this.reportAgent!.generateReport({
          tenantId,
          reportId,
          createdByUserId: options.createdByUserId,
          reportType: options.reportType,
          periodScope,
          suggestedTitle: effectiveDefaultTitle,
          systemPrompt: llmSystemPrompt,
          startIso: window.start.toISO()!,
          endIso: window.end.toISO()!,
          timezone: zone,
          currentTimeLabel: now.toFormat("yyyy-LL-dd HH:mm"),
          groupIds: options.groupIds,
          groupNames,
          maxDocuments: llmConfig.maxDocuments,
        });

        const normalized = normalizeReportDocument({
          contentMarkdown: result.contentMarkdown,
          fallbackTitle: effectiveDefaultTitle,
        });
        const summaryMarkdown = await this.generateAiSummarySafely(
          normalized.title,
          normalized.contentMarkdown,
          options.reportType,
        );

        await this.db.query(
          `UPDATE reports
           SET title=$3, content_markdown=$4, summary_markdown=$5, source_count=$6, document_count=$7,
               status='generated', model=$8, error=NULL, generated_at=now(), updated_at=now()
           WHERE id=$1 AND tenant_id=$2`,
          [
            reportId,
            tenantId,
            normalized.title,
            normalized.contentMarkdown,
            summaryMarkdown,
            result.sourceCount,
            result.documentCount,
            result.model,
          ],
        );

        if (options.send) {
          const readyReport = await this.getReport(tenantId, reportId);
          await this.delivery.deliver(
            readyReport as never,
            options.channels ?? [],
            options.recipients ?? [],
            tenantId,
          );
        }
      } catch (error) {
        const errMessage = error instanceof Error ? error.message : String(error);
        this.logger.error(`Agent report generation failed (${reportId}): ${errMessage}`);
        const fallback = normalizeReportDocument({
          contentMarkdown: "报告生成失败，请检查模型、沙箱环境与文章数据后重试。",
          title: effectiveDefaultTitle,
        });
        await this.db
          .query(
            `UPDATE reports
             SET title=$3, content_markdown=$4, status='failed', error=$5, updated_at=now()
             WHERE id=$1 AND tenant_id=$2`,
            [reportId, tenantId, fallback.title, fallback.contentMarkdown, errMessage.slice(0, 1000)],
          )
          .catch(() => undefined);
      } finally {
        this.activeGenerations = Math.max(this.activeGenerations - 1, 0);
      }
    };

    this.activeGenerations += 1;
    if (options.async) {
      void runJob().catch((error) => {
        this.logger.error(
          `Unhandled report generation background error (${reportId}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
      return this.getReport(tenantId, reportId);
    }

    await runJob();
    return this.getReport(tenantId, reportId);
  }

  private async resolveGroupNames(tenantId: string, groupIds: string[]): Promise<string[]> {
    if (!groupIds.length) return [];
    const res = await this.db.query<{ id: string; name: string }>(
      "SELECT id, name FROM source_groups WHERE tenant_id = $1 AND id = ANY($2::varchar[])",
      [tenantId, groupIds],
    );
    const byId = new Map(res.rows.map((row) => [row.id, row.name]));
    return groupIds.map((id) => byId.get(id) ?? id);
  }

  private async generateReport(options: GenerateOptions) {
    const tenantId = options.tenantId || DEFAULT_TENANT_ID;
    const zone = options.timezone ?? "Asia/Shanghai";
    const now = DateTime.now().setZone(zone);
    const periodScope = options.periodScope ?? "current";
    const window = resolveReportPeriodWindow(options.reportType, now, periodScope);
    const periodKey = options.periodKey ?? `manual:${options.reportType}:${now.toFormat("yyyy-LL-dd-HHmmss")}`;
    if (options.scheduleId) {
      const exists = await this.db.query<{ id: string }>(
        "SELECT id FROM reports WHERE schedule_id=$1 AND period_key=$2 AND tenant_id=$3",
        [options.scheduleId, periodKey, tenantId],
      );
      if (exists.rowCount) return this.getReport(tenantId, exists.rows[0].id);
    }

    const reportId = createId("rpt");
    const reportLabel = REPORT_TYPE_LABELS[options.reportType];
    const titleDate = formatReportTitleDate(options.reportType, window);
    const defaultTitle = `${titleDate} 市场情报${reportLabel}`;
    const llmConfig = await this.settings.get("llm");
    let sourceCount = 0;
    let documentCount = 0;
    let title = defaultTitle;
    let content = "";
    let summaryMarkdown: string | null = null;
    let model = "rule-based";
    let status = "generated";
    let failure: string | null = null;
    let usedSystemPrompt: string | null = null;
    let usedPromptId: string | null = null;
    let usedPromptName: string | null = null;
    try {
      const resolvedPromptMeta = await this.resolveSystemPrompt(
        tenantId,
        options.reportType,
        options.promptId,
        options.systemPrompt,
        options.promptMode,
      );
      usedPromptId = resolvedPromptMeta.promptId;
      usedPromptName = resolvedPromptMeta.promptName;
      const effectiveDefaultTitle = usedPromptName
        ? `${titleDate} ${usedPromptName}`
        : defaultTitle;
      title = effectiveDefaultTitle;

      const documents = await this.documents.listForReport(
        tenantId,
        window.start.toUTC().toISO()!,
        options.groupIds,
        llmConfig.maxDocuments,
        window.end.toUTC().toISO()!,
      );
      documentCount = documents.length;
      sourceCount = new Set(documents.map((item) => item.source_name)).size;
      if (!documents.length) {
        const normalized = normalizeReportDocument({
          contentMarkdown: "本期暂无符合条件的新文章。",
          title: effectiveDefaultTitle,
        });
        title = normalized.title;
        content = normalized.contentMarkdown;
      } else {
        const systemPrompt = resolvedPromptMeta.systemPrompt;
        usedSystemPrompt = systemPrompt;
        const llmSystemPrompt =
          resolvedPromptMeta.mode === "fulltext"
            ? `${systemPrompt}\n\n报告周期：${reportLabel}`
            : systemPrompt;
        const input = documents.map((document, index) =>
          `## ${index + 1}. ${document.title}\n来源：${document.source_name}\n发布时间：${document.published_at}\n链接：${document.canonical_url}\n正文：${String(document.content_markdown ?? "").slice(0, 3500)}`,
        ).join("\n\n");
        const completion = await this.llm.complete(
          llmSystemPrompt,
          `建议标题：${effectiveDefaultTitle}\n统计口径：${formatPeriodScopeLabel(options.reportType, periodScope)}\n统计周期：${window.start.toISO()} 至 ${window.end.toISO()}\n文章共 ${documentCount} 篇，来源 ${sourceCount} 个。\n\n${input}`,
        );
        const normalized = normalizeReportDocument({
          contentMarkdown: completion.content,
          fallbackTitle: effectiveDefaultTitle,
        });
        title = normalized.title;
        content = normalized.contentMarkdown;
        model = completion.model;
        summaryMarkdown = await this.generateAiSummarySafely(title, content, options.reportType);
      }
    } catch (error) {
      const normalized = normalizeReportDocument({
        contentMarkdown: "报告生成失败，请检查文章数据与 LLM 配置后重试。",
        title,
      });
      title = normalized.title;
      content = normalized.contentMarkdown;
      status = "failed";
      failure = error instanceof Error ? error.message : String(error);
    }

    try {
      await this.db.query(
        `INSERT INTO reports(id,tenant_id,created_by_user_id,schedule_id,report_type,period_key,title,summary_markdown,content_markdown,source_count,
           document_count,status,model,error,prompt_id,prompt_name,system_prompt,generated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::varchar(24),$13,$14,$15,$16,$17,
           CASE WHEN $12::text='generated' THEN now() ELSE NULL END)`,
        [
          reportId,
          tenantId,
          options.createdByUserId ?? null,
          options.scheduleId ?? null,
          options.reportType,
          periodKey,
          title,
          summaryMarkdown,
          content,
          sourceCount,
          documentCount,
          status,
          model,
          failure,
          usedPromptId,
          usedPromptName,
          usedSystemPrompt,
        ],
      );
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new ConflictException("该周期报告已生成");
      throw error;
    }
    let report = await this.getReport(tenantId, reportId);
    if (options.send && status === "generated") {
      await this.delivery.deliver(report as never, options.channels ?? [], options.recipients ?? [], tenantId);
      report = await this.getReport(tenantId, reportId);
    }
    return report;
  }

  async sendReport(tenantId: string, id: string, channels?: string[], recipients?: string[]) {
    const report = await this.getReport(tenantId, id) as Record<string, unknown>;
    if (report.status === "pending") throw new ConflictException("报告正在后台生成中，请稍候完成后再投递");
    if (report.status === "failed") throw new ConflictException("失败的报告不能发送，请先重新生成");
    return this.delivery.deliver(report as never, channels ?? ["email"], recipients ?? [], tenantId);
  }

  private async generateAiSummarySafely(
    title: string,
    contentMarkdown: string,
    reportType?: string,
  ): Promise<string | null> {
    const trimmed = contentMarkdown.trim();
    if (!trimmed || trimmed.includes("本期暂无符合条件的新文章") || typeof this.llm?.generateReportSummary !== "function") {
      return null;
    }
    try {
      const summary = await this.llm.generateReportSummary({
        title,
        contentMarkdown: trimmed,
        reportType,
      });
      return summary.trim() || null;
    } catch (error) {
      this.logger.warn(
        `AI report summary generation skipped (${title}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  private async resolveSystemPrompt(
    tenantId: string,
    reportType: ReportType,
    promptId?: string | null,
    overridePrompt?: string | null,
    overrideMode?: ReportPromptMode,
  ): Promise<{ systemPrompt: string; promptId: string | null; promptName: string | null; mode: ReportPromptMode }> {
    const explicit = normalizeCustomSystemPrompt(overridePrompt);
    const cleanPromptId = promptId?.trim() || null;

    if (typeof this.settings.getTenantReportPrompts === "function") {
      const configured = await this.settings.getTenantReportPrompts(tenantId);
      if (cleanPromptId) {
        const profile = (configured.profiles ?? []).find((item) => item.id === cleanPromptId);
        if (profile) {
          return {
            systemPrompt: explicit ?? profile.renderedPrompt,
            promptId: profile.id,
            promptName: profile.name,
            mode: explicit ? (overrideMode ?? "fulltext") : profile.mode,
          };
        }
        const builtinPlain = (configured.templates ?? []).find(
          (item) => item.id === cleanPromptId && item.builtin && item.kind === "fulltext",
        );
        if (builtinPlain) {
          return {
            systemPrompt: explicit ?? builtinPlain.content,
            promptId: builtinPlain.id,
            promptName: builtinPlain.name,
            mode: overrideMode ?? "fulltext",
          };
        }
      }
      if (explicit) {
        return { systemPrompt: explicit, promptId: null, promptName: null, mode: overrideMode ?? "fulltext" };
      }
      const effective = normalizeCustomSystemPrompt(configured.effective?.[reportType]);
      if (effective) {
        return {
          systemPrompt: effective,
          promptId: null,
          promptName: null,
          mode: configured.configs?.[reportType]?.mode === "template" ? "template" : "fulltext",
        };
      }
    }

    return {
      systemPrompt: explicit ?? buildDefaultReportSystemPrompt(reportType),
      promptId: null,
      promptName: null,
      mode: overrideMode ?? "fulltext",
    };
  }

  private async assertPromptProfileBelongsToTenant(tenantId: string, promptId: string): Promise<string | null> {
    if (typeof this.settings.getTenantReportPrompts !== "function") return null;
    const configured = await this.settings.getTenantReportPrompts(tenantId);
    const profile = (configured.profiles ?? []).find((item) => item.id === promptId);
    if (!profile) {
      throw new BadRequestException("所选的报告方案不存在或不属于当前工作空间");
    }
    return profile.name;
  }

  private async assertGroupsBelongToTenant(tenantId: string, groupIds: string[]) {
    const unique = [...new Set(groupIds)];
    const res = await this.db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM source_groups WHERE tenant_id = $1 AND id = ANY($2::varchar[])",
      [tenantId, unique],
    );
    if ((res.rows[0]?.count ?? 0) !== unique.length) {
      throw new BadRequestException("包含不存在或不属于当前工作空间的分组");
    }
  }
}
