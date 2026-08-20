import { Injectable } from "@nestjs/common";
import nodemailer from "nodemailer";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import { SettingsService } from "../settings/settings.service";

interface DeliverableReport {
  id: string;
  title: string;
  content_markdown: string;
  report_type: string;
  period_key: string;
}

@Injectable()
export class DeliveryService {
  constructor(private readonly db: PostgresService, private readonly settings: SettingsService) {}

  async deliver(report: DeliverableReport, channels: string[], recipients: string[]) {
    const results: Array<{ channel: string; recipient: string | null; status: string; error?: string }> = [];
    for (const channel of [...new Set(channels)]) {
      if (channel === "email") {
        const emails = recipients.filter((value) => value.includes("@"));
        for (const recipient of emails) results.push(await this.deliverOne(report, "email", recipient));
        if (!emails.length) results.push(await this.recordFailure(report.id, "email", null, "未配置邮件收件人"));
      }
      if (channel === "webhook") results.push(await this.deliverOne(report, "webhook", null));
    }
    const delivered = results.some((item) => item.status === "delivered");
    await this.db.query(
      `UPDATE reports SET status=$2,sent_at=CASE WHEN $2='sent' THEN now() ELSE sent_at END,updated_at=now() WHERE id=$1`,
      [report.id, delivered ? "sent" : "delivery_failed"],
    );
    return results;
  }

  private async deliverOne(report: DeliverableReport, channel: string, recipient: string | null) {
    try {
      const config = await this.settings.get("delivery");
      if (channel === "email") {
        if (!config.smtpHost || !config.mailFrom || !recipient) throw new Error("SMTP 配置不完整");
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
      } else {
        if (!config.webhookUrl) throw new Error("Webhook URL 未配置");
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
