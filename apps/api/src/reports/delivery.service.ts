import { Injectable, Logger, Optional } from "@nestjs/common";
import nodemailer from "nodemailer";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import { LlmService } from "../llm/llm.service";
import { SettingsService } from "../settings/settings.service";
import { parseWeComChatIds, WeComBotService } from "../settings/wecom-bot.service";
import { DEFAULT_TENANT_ID } from "../tenants/tenant.types";

interface DeliverableReport {
  id: string;
  tenant_id?: string | null;
  title: string;
  summary_markdown?: string | null;
  content_markdown: string;
  report_type: string;
  period_key: string;
  source_count?: number | null;
  document_count?: number | null;
}

@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(
    private readonly db: PostgresService,
    private readonly settings: SettingsService,
    private readonly wecomBot: WeComBotService,
    @Optional() private readonly llm?: LlmService,
  ) {}

  async deliver(
    report: DeliverableReport,
    channels: string[],
    recipients: string[],
    tenantId?: string,
  ) {
    const resolvedTenantId = tenantId || report.tenant_id || DEFAULT_TENANT_ID;
    const results: Array<{ channel: string; recipient: string | null; status: string; error?: string }> = [];
    for (const channel of [...new Set(channels)]) {
      if (channel === "email") {
        const emails = recipients.filter((value) => value.includes("@"));
        for (const recipient of emails) {
          results.push(await this.deliverOne(report, "email", recipient, resolvedTenantId));
        }
        if (!emails.length) {
          results.push(await this.recordFailure(report.id, "email", null, "未配置邮件收件人"));
        }
      }
      if (channel === "webhook") {
        results.push(await this.deliverOne(report, "webhook", null, resolvedTenantId));
      }
      if (channel === "wecom") {
        const config = await this.settings.getTenantDelivery(resolvedTenantId);
        const explicitTargets = parseWeComChatIds(recipients);
        const chatIds = explicitTargets.length
          ? explicitTargets
          : parseWeComChatIds(config.wecomDefaultChatId);
        if (!chatIds.length) {
          results.push(
            await this.recordFailure(
              report.id,
              "wecom",
              null,
              "未配置企业微信接收人（请在投递设置中绑定或填写接收人 UserID）",
            ),
          );
        } else {
          for (const chatId of chatIds) {
            results.push(await this.deliverOne(report, "wecom", chatId, resolvedTenantId));
          }
        }
      }
    }
    const delivered = results.some((item) => item.status === "delivered");
    await this.db.query(
      `UPDATE reports SET status=$2,sent_at=CASE WHEN $3 THEN now() ELSE sent_at END,updated_at=now() WHERE id=$1`,
      [report.id, delivered ? "sent" : "delivery_failed", delivered],
    );
    return results;
  }

  private async deliverOne(
    report: DeliverableReport,
    channel: string,
    recipient: string | null,
    tenantId: string,
  ) {
    try {
      const config = await this.settings.getTenantDelivery(tenantId);
      if (channel === "email") {
        if (!config.smtpHost || !config.mailFrom || !recipient) throw new Error("本工作空间 SMTP 配置不完整");
        const transporter = nodemailer.createTransport({
          host: config.smtpHost,
          port: config.smtpPort,
          secure: config.smtpSecure,
          auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPassword } : undefined,
        });
        await transporter.sendMail({
          from: config.mailFrom,
          to: recipient,
          subject: report.title,
          text: report.content_markdown,
          html: `<div style="font-family:system-ui;white-space:pre-wrap;line-height:1.7">${this.escapeHtml(report.content_markdown)}</div>`,
        });
      } else if (channel === "wecom") {
        if (!config.wecomBotId || !config.wecomBotSecret) {
          throw new Error("本工作空间尚未绑定企业微信 AI 机器人");
        }
        if (!recipient) {
          throw new Error("未指定企业微信接收人 UserID");
        }
        if (config.wecomSendMode === "markdown") {
          await this.wecomBot.sendMarkdown({
            botId: config.wecomBotId,
            secret: config.wecomBotSecret,
            chatId: recipient,
            title: report.title,
            markdown: report.content_markdown,
          });
        } else {
          const aiSummary = await this.ensureReportAiSummary(report);
          await this.wecomBot.sendMarkdownFile({
            botId: config.wecomBotId,
            secret: config.wecomBotSecret,
            chatId: recipient,
            title: report.title,
            reportType: report.report_type,
            periodKey: report.period_key,
            sourceCount: typeof report.source_count === "number" ? report.source_count : undefined,
            documentCount: typeof report.document_count === "number" ? report.document_count : undefined,
            markdown: report.content_markdown,
            aiSummary,
          });
        }
      } else {
        if (!config.webhookUrl) throw new Error("本工作空间 Webhook URL 未配置");
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (config.webhookBearerToken) headers.Authorization = `Bearer ${config.webhookBearerToken}`;
        const response = await fetch(config.webhookUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({
            event: "market.report.ready",
            report: {
              id: report.id,
              type: report.report_type,
              period: report.period_key,
              title: report.title,
              summary_markdown: report.summary_markdown ?? "",
              content_markdown: report.content_markdown,
            },
          }),
          signal: AbortSignal.timeout(30000),
        });
        if (!response.ok) throw new Error(`Webhook HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
      }
      await this.db.query(
        `INSERT INTO report_deliveries(id,report_id,channel,recipient,status,delivered_at) VALUES($1,$2,$3,$4,'delivered',now())`,
        [createId("dlv"), report.id, channel, recipient],
      );
      return { channel, recipient, status: "delivered" };
    } catch (error) {
      return this.recordFailure(report.id, channel, recipient, error instanceof Error ? error.message : String(error));
    }
  }

  private async ensureReportAiSummary(report: DeliverableReport): Promise<string | null> {
    const existing = report.summary_markdown?.trim();
    if (existing) return existing;
    const content = report.content_markdown?.trim();
    if (!content || typeof this.llm?.generateReportSummary !== "function") {
      return null;
    }
    try {
      const generated = await this.llm.generateReportSummary({
        title: report.title,
        contentMarkdown: content,
        reportType: report.report_type,
      });
      const cleaned = generated.trim();
      if (!cleaned) return null;
      report.summary_markdown = cleaned;
      await this.db
        .query("UPDATE reports SET summary_markdown=$2, updated_at=now() WHERE id=$1", [
          report.id,
          cleaned,
        ])
        .catch(() => undefined);
      return cleaned;
    } catch (error) {
      this.logger.warn(
        `On-demand AI report summary generation failed (${report.id}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  private async recordFailure(reportId: string, channel: string, recipient: string | null, error: string) {
    await this.db.query(
      `INSERT INTO report_deliveries(id,report_id,channel,recipient,status,error) VALUES($1,$2,$3,$4,'failed',$5)`,
      [createId("dlv"), reportId, channel, recipient, error.slice(0, 1000)],
    );
    return { channel, recipient, status: "failed", error };
  }

  private escapeHtml(value: string) {
    return value.replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
    })[character] ?? character);
  }
}
