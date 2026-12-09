export const REPORT_TYPES = ["daily", "weekly", "monthly", "quarterly", "yearly"] as const;

export type ReportType = (typeof REPORT_TYPES)[number];

export const REPORT_PERIOD_SCOPES = ["current", "previous"] as const;

export type ReportPeriodScope = (typeof REPORT_PERIOD_SCOPES)[number];

export const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  daily: "日报",
  weekly: "周报",
  monthly: "月报",
  quarterly: "季报",
  yearly: "年报",
};

export const REPORT_PERIOD_UNITS: Record<ReportType, "day" | "week" | "month" | "quarter" | "year"> = {
  daily: "day",
  weekly: "week",
  monthly: "month",
  quarterly: "quarter",
  yearly: "year",
};

export const REPORT_SYSTEM_PROMPT_MAX_LENGTH = 8000;

export function buildDefaultReportSystemPrompt(reportType: ReportType): string {
  const reportLabel = REPORT_TYPE_LABELS[reportType];
  return (
    `你是一名严谨的中文市场情报分析师。请基于给定文章形成${reportLabel}。` +
    "只使用输入中的事实，不杜撰；区分事实与判断；保留关键数字、公司、行业和时间；每条重要结论附文章标题作为来源。输出 Markdown：首行使用一级标题（# 报告标题），各章节使用二级标题（## 章节名）。结构应包含：核心摘要、公司与行业动态、供需/价格/订单/资本开支信号、风险与不确定性、值得持续跟踪的事项、文章索引。"
  );
}

export const DEFAULT_REPORT_SYSTEM_PROMPTS: Record<ReportType, string> = {
  daily: buildDefaultReportSystemPrompt("daily"),
  weekly: buildDefaultReportSystemPrompt("weekly"),
  monthly: buildDefaultReportSystemPrompt("monthly"),
  quarterly: buildDefaultReportSystemPrompt("quarterly"),
  yearly: buildDefaultReportSystemPrompt("yearly"),
};

export function normalizeCustomSystemPrompt(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
