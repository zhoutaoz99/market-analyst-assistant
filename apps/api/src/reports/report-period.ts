import { DateTime } from "luxon";
import { REPORT_PERIOD_UNITS, ReportPeriodScope, ReportType } from "./reports.types";

export interface ReportPeriodWindow {
  start: DateTime;
  end: DateTime;
  periodScope: ReportPeriodScope;
}

export interface ScheduleScopeInferenceInput {
  reportType: ReportType;
  sendTime?: string | null;
  weekDay?: number | null;
  monthDay?: number | null;
  quarterMonth?: number | null;
  yearMonth?: number | null;
}

export function normalizePeriodScope(value: unknown): ReportPeriodScope | undefined {
  if (value === "current" || value === "previous") return value;
  return undefined;
}

/**
 * Infers a sensible default period scope from a schedule's trigger timing:
 * - Daily before 12:00 -> previous full day (yesterday 00:00~23:59)
 * - Weekly on Monday -> previous full week (Mon~Sun)
 * - Monthly on day 1 -> previous full month
 * - Quarterly on quarter month 1 day 1 -> previous full quarter
 * - Yearly on Jan 1 -> previous full year
 * Otherwise defaults to current period-to-date.
 */
export function inferDefaultPeriodScope(input: ScheduleScopeInferenceInput): ReportPeriodScope {
  switch (input.reportType) {
    case "daily": {
      const match = /^(\d{1,2}):\d{2}$/.exec((input.sendTime ?? "").trim());
      if (!match) return "current";
      const hour = Number(match[1]);
      return Number.isInteger(hour) && hour >= 0 && hour < 12 ? "previous" : "current";
    }
    case "weekly":
      return (input.weekDay ?? 5) === 1 ? "previous" : "current";
    case "monthly":
      return (input.monthDay ?? 31) === 1 ? "previous" : "current";
    case "quarterly":
      return (input.quarterMonth ?? 3) === 1 && (input.monthDay ?? 31) === 1 ? "previous" : "current";
    case "yearly":
      return (input.yearMonth ?? 12) === 1 && (input.monthDay ?? 31) === 1 ? "previous" : "current";
  }
}

export function resolveReportPeriodWindow(
  reportType: ReportType,
  now: DateTime,
  periodScope: ReportPeriodScope = "current",
): ReportPeriodWindow {
  const unit = REPORT_PERIOD_UNITS[reportType];
  const currentStart = now.startOf(unit);
  if (periodScope === "previous") {
    const end = currentStart.minus({ milliseconds: 1 });
    const start = end.startOf(unit);
    return { start, end, periodScope: "previous" };
  }
  return { start: currentStart, end: now, periodScope: "current" };
}

export function formatScheduledPeriodKey(
  reportType: ReportType,
  window: Pick<ReportPeriodWindow, "start" | "end">,
): string {
  const anchor = window.start;
  if (reportType === "daily") return `daily:${anchor.toFormat("yyyy-LL-dd")}`;
  if (reportType === "weekly") {
    return `weekly:${anchor.weekYear}-W${String(anchor.weekNumber).padStart(2, "0")}`;
  }
  if (reportType === "monthly") return `monthly:${anchor.toFormat("yyyy-LL")}`;
  if (reportType === "quarterly") return `quarterly:${anchor.year}-Q${anchor.quarter}`;
  return `yearly:${anchor.year}`;
}

export function formatReportTitleDate(
  reportType: ReportType,
  window: Pick<ReportPeriodWindow, "start" | "end">,
): string {
  const anchor = window.end;
  if (reportType === "monthly") return anchor.toFormat("yyyy年LL月");
  if (reportType === "quarterly") return `${anchor.year}年第${anchor.quarter}季度`;
  if (reportType === "yearly") return `${anchor.year}年`;
  return anchor.toFormat("yyyy年LL月dd日");
}

const PERIOD_SCOPE_LABELS: Record<ReportPeriodScope, Record<ReportType, string>> = {
  previous: {
    daily: "上一完整周期（昨日全天）",
    weekly: "上一完整周期（上周全周）",
    monthly: "上一完整周期（上月全月）",
    quarterly: "上一完整周期（上季度全季）",
    yearly: "上一完整周期（上年度全年）",
  },
  current: {
    daily: "当前周期至今（今日至今）",
    weekly: "当前周期至今（本周至今）",
    monthly: "当前周期至今（本月至今）",
    quarterly: "当前周期至今（本季度至今）",
    yearly: "当前周期至今（本年度至今）",
  },
};

export function formatPeriodScopeLabel(
  reportType: ReportType,
  periodScope: ReportPeriodScope = "current",
): string {
  return PERIOD_SCOPE_LABELS[periodScope][reportType];
}
