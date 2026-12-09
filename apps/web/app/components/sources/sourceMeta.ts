import type { Source, TenantRole } from "../../lib/types";

export const TENANT_ROLE_LABELS: Record<TenantRole, string> = {
  owner: "所有者",
  admin: "管理员",
  editor: "编辑",
  viewer: "只读",
};

export const STRATEGY_LABELS: Record<string, string> = {
  rss: "RSS 订阅",
  list: "频道列表",
  daily_archive: "日期归档",
  browser: "浏览器渲染",
};

export function getSourceTypeMeta(source: Pick<Source, "provider" | "platform">): {
  key: "mp2rss" | "mcp" | "manual";
  label: string;
  title: string;
  tone: "emerald" | "indigo" | "neutral";
} {
  if (source.provider === "mcp" || source.platform === "web_site") {
    return {
      key: "mcp",
      label: "网站",
      title: "行业网站（MCP 数字员工）",
      tone: "indigo",
    };
  }
  if (source.provider === "mp2rss") {
    return {
      key: "mp2rss",
      label: "公众号",
      title: "微信公众号（Mp2RSS）",
      tone: "emerald",
    };
  }
  return {
    key: "manual",
    label: "手动",
    title: "手动导入来源",
    tone: "neutral",
  };
}

export function isAlertSource(source: Pick<Source, "enabled" | "provider_status">): boolean {
  return (
    source.enabled &&
    (source.provider_status === "degraded" ||
      source.provider_status === "auth_required" ||
      source.provider_status === "rate_limited")
  );
}

export function formatOwnerLabel(item: {
  owner_display_name?: string | null;
  owner_username?: string | null;
  owner_employee_no?: string | null;
}): string {
  const parts: string[] = [];
  if (item.owner_display_name) parts.push(item.owner_display_name);
  else if (item.owner_username) parts.push(`@${item.owner_username}`);
  if (item.owner_employee_no) parts.push(item.owner_employee_no);
  return parts.join(" · ");
}
