import { ReportType } from "./types";

export const REPORT_TYPES: readonly ReportType[] = [
  "daily",
  "weekly",
  "monthly",
  "quarterly",
  "yearly",
];

export const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  daily: "日报",
  weekly: "周报",
  monthly: "月报",
  quarterly: "季报",
  yearly: "年报",
};

export const REPORT_TYPE_SHORT: Record<ReportType, string> = {
  daily: "日",
  weekly: "周",
  monthly: "月",
  quarterly: "季",
  yearly: "年",
};

export const REPORT_TYPE_BADGE_CLASS: Record<ReportType, string> = {
  daily: "badge-emerald",
  weekly: "badge-amber",
  monthly: "badge-purple",
  quarterly: "badge-indigo",
  yearly: "badge-crimson",
};

export const REPORT_STATUS_META: Record<string, { label: string; tone: "emerald" | "indigo" | "crimson" | "amber" | "neutral" }> = {
  sent: { label: "已投递", tone: "emerald" },
  delivered: { label: "已投递", tone: "emerald" },
  generated: { label: "已生成", tone: "indigo" },
  completed: { label: "已生成", tone: "indigo" },
  delivery_failed: { label: "投递失败", tone: "crimson" },
  failed: { label: "生成失败", tone: "crimson" },
  pending: { label: "生成中", tone: "amber" },
};

export const SOURCE_STATUS_META: Record<string, { label: string; tone: "emerald" | "amber" | "crimson" | "indigo" | "neutral" }> = {
  active: { label: "同步正常", tone: "emerald" },
  manual: { label: "手动来源", tone: "neutral" },
  syncing: { label: "采集中", tone: "indigo" },
  rate_limited: { label: "接口限流", tone: "amber" },
  auth_required: { label: "需要授权", tone: "crimson" },
  degraded: { label: "同步异常", tone: "crimson" },
};

export const DEFAULT_MP2RSS_POLL_INTERVAL_SEC = 1800;

export const MP2RSS_POLL_INTERVAL_OPTIONS = [
  { value: 300, label: "每 5 分钟" },
  { value: 900, label: "每 15 分钟" },
  { value: 1800, label: "每 30 分钟" },
  { value: 3600, label: "每 1 小时" },
  { value: 21600, label: "每 6 小时" },
  { value: 86400, label: "每天" },
] as const;

export function formatPollIntervalPhrase(seconds?: number): string {
  const sec =
    typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
      ? Math.round(seconds)
      : DEFAULT_MP2RSS_POLL_INTERVAL_SEC;
  const preset = MP2RSS_POLL_INTERVAL_OPTIONS.find((item) => item.value === sec);
  if (preset) return preset.label;
  if (sec % 3600 === 0) return `每 ${sec / 3600} 小时`;
  if (sec % 60 === 0) return `每 ${sec / 60} 分钟`;
  return `每 ${sec} 秒`;
}

export const GROUP_COLOR_SWATCHES = [
  "#0f6e5d",
  "#395b8c",
  "#c27a1d",
  "#7c4fa3",
  "#c23946",
  "#267a99",
  "#4c7a3b",
  "#5a6b65",
];

export function extractMarkdownExcerpt(markdown: string, maxLength = 150): string {
  if (!markdown) return "暂无报告正文内容。";
  const cleaned = markdown
    .replace(/^#{1,6}\s+.*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_~>#|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "暂无报告正文预览。";
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned;
}

export function downloadMarkdownFile(title: string, markdown: string) {
  const safeName = title.replace(/[\\/:*?"<>|]/g, "-").trim() || "report";
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${safeName}.md`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export async function copyTextToClipboard(content: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(content);
      return;
    } catch {
      // Fallback below
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = content;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  textarea.remove();
  if (!ok) throw new Error("复制失败，请手动选择复制");
}

export function articleHtmlDocument(contentHtml: string) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; font-src https: data:; media-src https:;">
  <base target="_blank">
  <style>
    * { box-sizing: border-box; }
    html { color: #21302b; background: #ffffff; }
    body { max-width: 740px; margin: 0 auto; padding: 24px 20px 56px; overflow-wrap: anywhere; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif; font-size: 15.5px; line-height: 1.85; }
    img { max-width: 100% !important; height: auto !important; border-radius: 6px; }
    table { width: 100%; border-collapse: collapse; margin: 14px 0; }
    td, th { padding: 8px 10px; border: 1px solid #e2e8e5; }
    pre { max-width: 100%; padding: 14px; overflow: auto; background: #eff3f1; border-radius: 8px; }
    a { color: #0f6e5d; }
  </style>
</head>
<body>${contentHtml}</body>
</html>`;
}
