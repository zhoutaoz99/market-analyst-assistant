export function toolLabel(name: string, input?: Record<string, unknown>): string {
  if (name === "bash" && typeof input?.command === "string") {
    const cmd = input.command.trim();
    if (/^intel\s+groups\b/.test(cmd)) return "查询分组";
    if (/^intel\s+sources\b/.test(cmd)) return "查询公众号";
    if (/^intel\s+articles\s+search\b/.test(cmd)) return "检索文章";
    if (/^intel\s+articles\s+get\b/.test(cmd)) return "拉取全文";
    if (/^intel\s+reports\s+list\b/.test(cmd)) return "查询报告";
    if (/^intel\s+reports\s+pull\b/.test(cmd)) return "拉取报告";
    if (/^intel\s+reports\s+(create|save)\b/.test(cmd)) return "保存报告";
    if (/^intel\s+reports\s+(update|push)\b/.test(cmd)) return "更新报告";
    return "执行命令";
  }

  const labels: Record<string, string> = {
    // Pi system tools
    read: "读取文件",
    write: "写入文件",
    edit: "局部编辑",
    bash: "执行命令",
    grep: "检索工作区",
    ls: "浏览工作区",
    // Legacy tools (preserved for historical messages)
    list_groups: "查询分组",
    list_sources: "查询公众号",
    search_articles: "检索文章",
    get_article: "读取文章",
    list_reports: "查询报告",
    get_report: "读取报告",
    create_report: "保存报告",
    update_report: "更新报告",
  };
  return labels[name] ?? name;
}

export function publicToolInput(name: string, input: Record<string, unknown>): Record<string, unknown> {
  if (name === "bash") {
    const command = typeof input.command === "string" ? sanitizeCommandForDisplay(input.command) : undefined;
    return command ? { command } : {};
  }
  if (name === "read") {
    return pickDefined(input, ["path", "offset", "limit"]);
  }
  if (name === "write") {
    const out = pickDefined(input, ["path"]);
    if (typeof input.content === "string") {
      out.chars = input.content.length;
    }
    return out;
  }
  if (name === "edit") {
    return pickDefined(input, ["path"]);
  }
  if (name === "grep") {
    return pickDefined(input, ["pattern", "path", "limit"]);
  }
  if (name === "ls") {
    return pickDefined(input, ["path"]);
  }

  // Legacy business tools (for backward compatibility)
  const legacyAllowed: Record<string, string[]> = {
    list_groups: [],
    list_sources: ["groupIds", "name"],
    search_articles: ["groupIds", "sourceIds", "publishedAfter", "publishedBefore", "keyword", "limit"],
    get_article: ["articleId"],
    list_reports: ["limit"],
    get_report: ["reportId"],
    create_report: ["title", "reportType", "documentIds"],
    update_report: ["reportId", "title", "editInstruction"],
  };
  return pickDefined(input, legacyAllowed[name] ?? []);
}

export function toolResultSummary(
  name: string,
  details: unknown,
  ok: boolean,
  fallbackText?: string,
): string {
  if (!ok) {
    const errText =
      (details && typeof details === "object" && "error" in details
        ? String((details as { error?: unknown }).error ?? "")
        : "") ||
      fallbackText ||
      "未知错误";
    return `执行失败：${errText.replace(/\s+/g, " ").trim().slice(0, 160)}`;
  }

  const value = (details && typeof details === "object" ? details : {}) as Record<string, unknown>;

  if (name === "read") {
    const file = String(value.path ?? "文件");
    if (typeof value.startLine === "number" && typeof value.endLine === "number") {
      return `已读取 ${file}（第 ${value.startLine}-${value.endLine} 行）`;
    }
    return `已读取 ${file}`;
  }
  if (name === "write") {
    const file = String(value.path ?? "文件");
    const lines = typeof value.lines === "number" ? `（${value.lines} 行）` : "";
    return `已写入 ${file}${lines}`;
  }
  if (name === "edit") {
    const file = String(value.path ?? "文件");
    const added = typeof value.addedLines === "number" ? value.addedLines : 0;
    const removed = typeof value.removedLines === "number" ? value.removedLines : 0;
    return `已局部编辑 ${file}（+${added} / -${removed} 行）`;
  }
  if (name === "grep") {
    const count = Number(value.matchCount ?? 0);
    const files = Number(value.fileCount ?? 0);
    return count > 0 ? `在 ${files} 个文件中找到 ${count} 处匹配` : "未找到匹配内容";
  }
  if (name === "ls") {
    const dir = String(value.path ?? ".");
    return `目录 ${dir} 共 ${Number(value.entryCount ?? 0)} 项`;
  }
  if (name === "bash") {
    if (typeof value.intelSummary === "string" && value.intelSummary) {
      return value.intelSummary;
    }
    const firstLine = (fallbackText ?? "").split(/\r?\n/).find((l) => l.trim())?.trim();
    return firstLine ? firstLine.slice(0, 120) : "命令执行完成";
  }

  return "执行完成";
}

function pickDefined(input: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    if (input[key] !== undefined) {
      result[key] = input[key];
    }
  }
  return result;
}

function sanitizeCommandForDisplay(command: string): string {
  return command
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***")
    .replace(/INTEL_BRIDGE_TOKEN=\S+/g, "INTEL_BRIDGE_TOKEN=***")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
}

export function sanitizeToolOutputForDisplay(output: string): string {
  return output
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***")
    .replace(/INTEL_BRIDGE_TOKEN=\S+/g, "INTEL_BRIDGE_TOKEN=***")
    .trim()
    .slice(0, 4000);
}
