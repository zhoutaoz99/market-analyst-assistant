export const REPORT_TYPES = ["daily", "weekly", "monthly"] as const;

export type ReportType = (typeof REPORT_TYPES)[number];

export const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  daily: "日报",
  weekly: "周报",
  monthly: "月报",
};

export const REPORT_PERIOD_UNITS: Record<ReportType, "day" | "week" | "month"> = {
  daily: "day",
  weekly: "week",
  monthly: "month",
};
