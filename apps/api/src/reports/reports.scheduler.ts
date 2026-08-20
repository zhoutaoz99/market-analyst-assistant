import { Injectable, Logger } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { DateTime } from "luxon";
import { PostgresService } from "../data/postgres.service";
import { ReportsService } from "./reports.service";

interface ScheduleRow {
  id: string;
  report_type: "daily" | "weekly";
  group_ids: string[];
  timezone: string;
  send_time: string;
  week_day: number;
  channels: string[];
  recipients: string[];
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
      const schedules = await this.db.query<ScheduleRow>("SELECT * FROM report_schedules WHERE enabled");
      for (const schedule of schedules.rows) {
        const now = DateTime.now().setZone(schedule.timezone);
        if (!now.isValid) {
          this.logger.warn(`Invalid timezone on schedule ${schedule.id}`);
          continue;
        }
        const [hour, minute] = schedule.send_time.split(":").map(Number);
        const dueByTime = now.hour > hour || (now.hour === hour && now.minute >= minute);
        const dueByDay = schedule.report_type === "daily" || now.weekday === schedule.week_day;
        if (!dueByTime || !dueByDay) continue;
        const periodKey = schedule.report_type === "daily"
          ? `daily:${now.toFormat("yyyy-LL-dd")}`
          : `weekly:${now.weekYear}-W${String(now.weekNumber).padStart(2, "0")}`;
        try {
          await this.reports.generate({
            reportType: schedule.report_type,
            groupIds: schedule.group_ids ?? [],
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
