import type { ReportPeriodScope, ReportType } from "./types";

export interface ScheduleScopeTiming {
  reportType: ReportType;
  sendTime?: string;
  weekDay?: number;
  monthDay?: number;
  quarterMonth?: number;
  yearMonth?: number;
}

export interface PeriodScopeOption {
  value: ReportPeriodScope;
  shortLabel: string;
  label: string;
}

export const DEFAULT_REPORT_SEND_TIME = "09:00";

export function inferDefaultPeriodScope(input: ScheduleScopeTiming): ReportPeriodScope {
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

export function resolveSchedulePeriodScope(
  schedule: {
    report_type: ReportType;
    send_time?: string;
    week_day?: number;
    month_day?: number;
    quarter_month?: number;
    year_month?: number;
    period_scope?: ReportPeriodScope;
  },
): ReportPeriodScope {
  if (schedule.period_scope === "current" || schedule.period_scope === "previous") {
    return schedule.period_scope;
  }
  return inferDefaultPeriodScope({
    reportType: schedule.report_type,
    sendTime: schedule.send_time,
    weekDay: schedule.week_day,
    monthDay: schedule.month_day,
    quarterMonth: schedule.quarter_month,
    yearMonth: schedule.year_month,
  });
}

const SCOPE_OPTIONS_BY_TYPE: Record<ReportType, readonly [PeriodScopeOption, PeriodScopeOption]> = {
  daily: [
    { value: "previous", shortLabel: "昨日全天", label: "上一完整周期（昨日全天 00:00 ~ 23:59）" },
    { value: "current", shortLabel: "当日至今", label: "当前周期至今（当日 00:00 至发送时）" },
  ],
  weekly: [
    { value: "previous", shortLabel: "上周全周", label: "上一完整周期（上周一 00:00 ~ 周日 23:59）" },
    { value: "current", shortLabel: "本周至今", label: "当前周期至今（本周一 00:00 至发送时）" },
  ],
  monthly: [
    { value: "previous", shortLabel: "上月全月", label: "上一完整周期（上月 1 日 ~ 月末 23:59）" },
    { value: "current", shortLabel: "本月至今", label: "当前周期至今（本月 1 日至发送时）" },
  ],
  quarterly: [
    { value: "previous", shortLabel: "上季全季", label: "上一完整周期（上季度完整季度）" },
    { value: "current", shortLabel: "本季至今", label: "当前周期至今（本季度首日至发送时）" },
  ],
  yearly: [
    { value: "previous", shortLabel: "上年全年", label: "上一完整周期（上年度完整自然年）" },
    { value: "current", shortLabel: "本年至今", label: "当前周期至今（本年 1 月 1 日至发送时）" },
  ],
};

const MANUAL_SCOPE_OPTIONS_BY_TYPE: Record<ReportType, readonly [PeriodScopeOption, PeriodScopeOption]> = {
  daily: [
    { value: "current", shortLabel: "今日至今", label: "今日至今（今日 00:00 至当前）" },
    { value: "previous", shortLabel: "昨日全天", label: "昨日全天（昨日 00:00 ~ 23:59）" },
  ],
  weekly: [
    { value: "current", shortLabel: "本周至今", label: "本周至今（本周一 00:00 至当前）" },
    { value: "previous", shortLabel: "上周全周", label: "上周全周（上周一 ~ 上周日）" },
  ],
  monthly: [
    { value: "current", shortLabel: "本月至今", label: "本月至今（本月 1 日至当前）" },
    { value: "previous", shortLabel: "上月全月", label: "上月全月（上月 1 日 ~ 月末）" },
  ],
  quarterly: [
    { value: "current", shortLabel: "本季度至今", label: "本季度至今（本季度首日至当前）" },
    { value: "previous", shortLabel: "上季度全季", label: "上季度全季（上一完整季度）" },
  ],
  yearly: [
    { value: "current", shortLabel: "本年度至今", label: "本年度至今（本年 1 月 1 日至当前）" },
    { value: "previous", shortLabel: "上年度全年", label: "上年度全年（上一完整自然年）" },
  ],
};

export function getScheduleScopeOptions(reportType: ReportType): readonly PeriodScopeOption[] {
  return SCOPE_OPTIONS_BY_TYPE[reportType];
}

export function getManualScopeOptions(reportType: ReportType): readonly PeriodScopeOption[] {
  return MANUAL_SCOPE_OPTIONS_BY_TYPE[reportType];
}

export function getPeriodScopeShortLabel(
  reportType: ReportType,
  periodScope: ReportPeriodScope,
): string {
  const found = SCOPE_OPTIONS_BY_TYPE[reportType].find((item) => item.value === periodScope);
  return found?.shortLabel ?? (periodScope === "previous" ? "上周期" : "本周期");
}

export function describePeriodScopeWindowHint(
  reportType: ReportType,
  periodScope: ReportPeriodScope,
): string {
  if (reportType === "daily") {
    return periodScope === "previous"
      ? "统计「前一日 00:00 至 23:59」全天发布的文章。"
      : "统计「当日 00:00 至生成时」发布的文章。";
  }
  if (reportType === "weekly") {
    return periodScope === "previous"
      ? "统计「上一完整自然周（周一 00:00 至周日 23:59）」发布的文章。"
      : "统计「本周一 00:00 至生成时」发布的文章。";
  }
  if (reportType === "monthly") {
    return periodScope === "previous"
      ? "统计「上一完整自然月（1 日 00:00 至月末 23:59）」发布的文章。"
      : "统计「本月 1 日 00:00 至生成时」发布的文章。";
  }
  if (reportType === "quarterly") {
    return periodScope === "previous"
      ? "统计「上一完整自然季度」发布的文章。"
      : "统计「本季度首日 00:00 至生成时」发布的文章。";
  }
  return periodScope === "previous"
    ? "统计「上一完整自然年（1 月 1 日至 12 月 31 日）」发布的文章。"
    : "统计「本年 1 月 1 日 00:00 至生成时」发布的文章。";
}

export function describeScheduleWindowHint(
  reportType: ReportType,
  periodScope: ReportPeriodScope,
  sendTime: string,
): string {
  const time = sendTime || DEFAULT_REPORT_SEND_TIME;
  if (reportType === "daily") {
    return periodScope === "previous"
      ? `每天 ${time} 触发时，统计「前一日 00:00 至 23:59」全天文章。`
      : `每天 ${time} 触发时，统计「当日 00:00 至 ${time}」期间发布的文章。`;
  }
  if (reportType === "weekly") {
    return periodScope === "previous"
      ? `每次 ${time} 触发时，统计「上一完整自然周（周一 00:00 至周日 23:59）」的文章。`
      : `每次 ${time} 触发时，统计「本周一 00:00 至触发时（${time}）」期间发布的文章。`;
  }
  if (reportType === "monthly") {
    return periodScope === "previous"
      ? `每次 ${time} 触发时，统计「上一完整自然月（1 日 00:00 至月末 23:59）」的文章。`
      : `每次 ${time} 触发时，统计「本月 1 日 00:00 至触发时（${time}）」期间发布的文章。`;
  }
  if (reportType === "quarterly") {
    return periodScope === "previous"
      ? `每次 ${time} 触发时，统计「上一完整自然季度」期间发布的文章。`
      : `每次 ${time} 触发时，统计「本季度首日 00:00 至触发时（${time}）」期间发布的文章。`;
  }
  return periodScope === "previous"
    ? `每次 ${time} 触发时，统计「上一完整自然年（1 月 1 日至 12 月 31 日）」的文章。`
    : `每次 ${time} 触发时，统计「本年 1 月 1 日 00:00 至触发时（${time}）」期间发布的文章。`;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function getShanghaiDateParts(date: Date): { year: number; month: number; day: number } {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(date);
  const get = (type: string) => Number(parts.find((item) => item.type === type)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day") };
}

function daysInUtcMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function formatManualWindowPreview(
  reportType: ReportType,
  periodScope: ReportPeriodScope,
  now = new Date(),
): string {
  const { year, month, day } = getShanghaiDateParts(now);
  const todayUtc = new Date(Date.UTC(year, month - 1, day));

  if (reportType === "daily") {
    if (periodScope === "previous") {
      const prev = new Date(todayUtc.getTime() - 86_400_000);
      return `${formatYmd(prev.getUTCFullYear(), prev.getUTCMonth() + 1, prev.getUTCDate())} 00:00 至 23:59（全天）`;
    }
    return `${formatYmd(year, month, day)} 00:00 至当前`;
  }

  if (reportType === "weekly") {
    const isoDay = todayUtc.getUTCDay() === 0 ? 7 : todayUtc.getUTCDay();
    const thisMonday = new Date(todayUtc.getTime() - (isoDay - 1) * 86_400_000);
    if (periodScope === "previous") {
      const prevMonday = new Date(thisMonday.getTime() - 7 * 86_400_000);
      const prevSunday = new Date(thisMonday.getTime() - 86_400_000);
      return `${formatYmd(prevMonday.getUTCFullYear(), prevMonday.getUTCMonth() + 1, prevMonday.getUTCDate())} 00:00 至 ${formatYmd(prevSunday.getUTCFullYear(), prevSunday.getUTCMonth() + 1, prevSunday.getUTCDate())} 23:59`;
    }
    return `${formatYmd(thisMonday.getUTCFullYear(), thisMonday.getUTCMonth() + 1, thisMonday.getUTCDate())} 00:00 至当前`;
  }

  if (reportType === "monthly") {
    if (periodScope === "previous") {
      const prevYear = month === 1 ? year - 1 : year;
      const prevMonth = month === 1 ? 12 : month - 1;
      const lastDay = daysInUtcMonth(prevYear, prevMonth);
      return `${formatYmd(prevYear, prevMonth, 1)} 00:00 至 ${formatYmd(prevYear, prevMonth, lastDay)} 23:59`;
    }
    return `${formatYmd(year, month, 1)} 00:00 至当前`;
  }

  if (reportType === "quarterly") {
    const currentQuarter = Math.floor((month - 1) / 3) + 1;
    if (periodScope === "previous") {
      const prevQuarter = currentQuarter === 1 ? 4 : currentQuarter - 1;
      const prevYear = currentQuarter === 1 ? year - 1 : year;
      const startMonth = (prevQuarter - 1) * 3 + 1;
      const endMonth = startMonth + 2;
      const lastDay = daysInUtcMonth(prevYear, endMonth);
      return `${formatYmd(prevYear, startMonth, 1)} 00:00 至 ${formatYmd(prevYear, endMonth, lastDay)} 23:59`;
    }
    const startMonth = (currentQuarter - 1) * 3 + 1;
    return `${formatYmd(year, startMonth, 1)} 00:00 至当前`;
  }

  if (periodScope === "previous") {
    return `${year - 1}-01-01 00:00 至 ${year - 1}-12-31 23:59`;
  }
  return `${year}-01-01 00:00 至当前`;
}
