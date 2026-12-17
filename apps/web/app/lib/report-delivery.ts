import {
  DEFAULT_REPORT_SEND_TIME,
  inferDefaultPeriodScope,
  resolveSchedulePeriodScope,
} from "./report-period";
import type { ReportPeriodScope, ReportPromptProfile, ReportSchedule } from "./types";

export interface ReportExecutionConfig {
  channels: string[];
  recipients: string[];
  periodScope: ReportPeriodScope;
}

function uniqueList(list: string[] | undefined | null): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list ?? []) {
    const cleaned = typeof item === "string" ? item.trim() : "";
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

/**
 * 解析方案立即执行时应使用的配置：
 * - 方案自身已保存的投递渠道/接收人/统计范围优先（包括显式的空渠道 = 仅归档）；
 * - 旧方案未保存这些字段时，回退到其主定时计划（即使该计划已停用），保证存量配置不丢；
 * - 从未配置过投递的旧方案视为无渠道，仅生成归档。
 */
export function resolveProfileExecutionConfig(
  profile: Pick<ReportPromptProfile, "reportType" | "deliveryChannels" | "deliveryRecipients" | "periodScope">,
  primarySchedule?: ReportSchedule | null,
): ReportExecutionConfig {
  const channels =
    profile.deliveryChannels !== undefined
      ? uniqueList(profile.deliveryChannels)
      : uniqueList(primarySchedule?.channels);
  const recipients =
    profile.deliveryRecipients !== undefined
      ? uniqueList(profile.deliveryRecipients)
      : uniqueList(primarySchedule?.recipients);
  const periodScope =
    profile.periodScope ??
    (primarySchedule
      ? resolveSchedulePeriodScope(primarySchedule)
      : inferDefaultPeriodScope({
          reportType: profile.reportType,
          sendTime: DEFAULT_REPORT_SEND_TIME,
        }));
  return { channels, recipients, periodScope };
}

const DELIVERY_CHANNEL_LABELS: Record<string, string> = {
  wecom: "企业微信",
  email: "邮件",
  webhook: "Webhook",
};

/** 面向用户的投递目标摘要，例如：企业微信（默认接收人） + 邮件（a@example.com） */
export function describeDeliveryTargets(channels: string[], recipients: string[]): string {
  const targets = uniqueList(recipients);
  return uniqueList(channels)
    .map((channel) => {
      if (channel === "wecom") {
        const ids = targets.filter((item) => !item.includes("@"));
        return ids.length
          ? `${DELIVERY_CHANNEL_LABELS.wecom}（${ids.join("、")}）`
          : `${DELIVERY_CHANNEL_LABELS.wecom}（默认接收人）`;
      }
      if (channel === "email") {
        const emails = targets.filter((item) => item.includes("@"));
        return emails.length
          ? `${DELIVERY_CHANNEL_LABELS.email}（${emails.join("、")}）`
          : DELIVERY_CHANNEL_LABELS.email;
      }
      return DELIVERY_CHANNEL_LABELS[channel] ?? channel;
    })
    .join(" + ");
}
