import { Injectable, Logger } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { DateTime } from "luxon";
import { PostgresService } from "../data/postgres.service";
import { DEFAULT_TENANT_ID } from "../tenants/tenant.types";
import { ReportsService } from "./reports.service";
import { normalizeCustomSystemPrompt, ReportType } from "./reports.types";

interface ScheduleRow {
  id: string;
  tenant_id: string | null;
  report_type: ReportType;
  group_ids: string[];
  timezone: string;
  send_time: string;
  week_day: number;
  month_day: number;
  quarter_month?: number;
  year_month?: number;
  channels: string[];
  recipients: string[];
  prompt_id?: string | null;
  system_prompt?: string | null;
}

@Injectable()
export class ReportsScheduler {
  private readonly logger = new Logger(ReportsScheduler.name);
  private running = false;

  constructor(private readonly db: PostgresService, private readonly reports: ReportsService) {}

  @Interval(60000)
  async tick() {
    if (process.env.REPORT_SCHEDULER_ENABLED === "false" || this.running) return;
    this.running = true;
    try {
      const schedules = await this.db.query<ScheduleRow>(
        `SELECT s.* FROM report_schedules s
         LEFT JOIN tenants t ON t.id = s.tenant_id
         WHERE s.enabled AND (t.id IS NULL OR t.disabled = FALSE)`,
      );
      for (const schedule of schedules.rows) {
        const now = DateTime.now().setZone(schedule.timezone);
        if (!now.isValid) {
          this.logger.warn(`Invalid timezone on schedule ${schedule.id}`);
          continue;
        }
        const [hour, minute] = schedule.send_time.split(":").map(Number);
        const dueByTime = now.hour > hour || (now.hour === hour && now.minute >= minute);
        const clampedMonthDay = Math.min(schedule.month_day ?? 31, now.daysInMonth ?? 31);
        const monthInQuarter = ((now.month - 1) % 3) + 1;
        const dueByDay = schedule.report_type === "daily"
          || (schedule.report_type === "weekly" && now.weekday === schedule.week_day)
          || (schedule.report_type === "monthly" && now.day === clampedMonthDay)
          || (schedule.report_type === "quarterly"
            && monthInQuarter === (schedule.quarter_month ?? 3)
            && now.day === clampedMonthDay)
          || (schedule.report_type === "yearly"
            && now.month === (schedule.year_month ?? 12)
            && now.day === clampedMonthDay);
        if (!dueByTime || !dueByDay) continue;
        const periodKey = schedule.report_type === "daily"
          ? `daily:${now.toFormat("yyyy-LL-dd")}`
          : schedule.report_type === "weekly"
            ? `weekly:${now.weekYear}-W${String(now.weekNumber).padStart(2, "0")}`
            : schedule.report_type === "monthly"
              ? `monthly:${now.toFormat("yyyy-LL")}`
              : schedule.report_type === "quarterly"
                ? `quarterly:${now.year}-Q${now.quarter}`
                : `yearly:${now.year}`;
        try {
          const customPrompt = normalizeCustomSystemPrompt(schedule.system_prompt);
          const promptId = schedule.prompt_id?.trim() || null;
          await this.reports.generate({
            tenantId: schedule.tenant_id || DEFAULT_TENANT_ID,
            reportType: schedule.report_type,
            groupIds: schedule.group_ids ?? [],
            ...(promptId ? { promptId } : {}),
            ...(customPrompt ? { systemPrompt: customPrompt } : {}),
            scheduleId: schedule.id,
            periodKey,
            timezone: schedule.timezone,
            send: true,
            channels: schedule.channels ?? [],
            recipients: schedule.recipients ?? [],
          });
          await this.db.query("UPDATE report_schedules SET last_run_at=now(),updated_at=now() WHERE id=$1", [schedule.id]);
        } catch (error) {
          this.logger.error(`Report schedule ${schedule.id} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
