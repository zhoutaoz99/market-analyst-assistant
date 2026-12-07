export type IntelActionName =
  | "groups"
  | "sources"
  | "articles.search"
  | "articles.get"
  | "reports.list"
  | "reports.pull"
  | "reports.create"
  | "reports.update";

export interface ParsedIntelCommand {
  action: IntelActionName;
  params: Record<string, unknown>;
}

export const INTEL_CLI_HELP = `用法:
  intel groups
  intel sources [--group <id[,id...]>] [--name <关键词>]
  intel articles search [--group <id[,id...]>] [--source <id[,id...]>] [--after <ISO>] [--before <ISO>] [--keyword <词>] [--limit <1-100>]
  intel articles get <articleId>
  intel reports list [--limit <1-20>]
  intel reports pull <reportId>
  intel reports create --file <reports/draft.md> --type <daily|weekly|monthly|quarterly|yearly> [--title <标题>] [--docs <id1,id2>]
  intel reports update <reportId> --file <reports/<id>.md> [--title <标题>] [--instruction <修改说明>]`;

/**
 * Parses `intel` CLI arguments (excluding the leading `intel` executable token).
 * Throws descriptive errors that guide the LLM to self-correct invalid flags.
 */
export function parseIntelArgs(argv: string[]): ParsedIntelCommand | { help: true } {
  if (!argv.length || argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
    return { help: true };
  }

  const [resource, sub, ...rest] = argv;

  if (resource === "groups") {
    return { action: "groups", params: {} };
  }

  if (resource === "sources") {
    const flags = parseFlags(argv.slice(1));
    return {
      action: "sources",
      params: {
        groupIds: splitListValues(flags.getAll("group", "group-id", "groupIds")),
        name: flags.getOne("name"),
      },
    };
  }

  if (resource === "articles") {
    if (!sub || sub === "-h" || sub === "--help") return { help: true };
    if (sub === "search") {
      const flags = parseFlags(rest);
      const limitRaw = flags.getOne("limit");
      const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
      if (limit !== undefined && !Number.isFinite(limit)) {
        throw new Error(`--limit 必须是数字，收到：${limitRaw}`);
      }
      return {
        action: "articles.search",
        params: {
          groupIds: splitListValues(flags.getAll("group", "group-id", "groupIds")),
          sourceIds: splitListValues(flags.getAll("source", "source-id", "sourceIds")),
          publishedAfter: flags.getOne("after", "published-after", "publishedAfter"),
          publishedBefore: flags.getOne("before", "published-before", "publishedBefore"),
          keyword: flags.getOne("keyword", "k", "q"),
          limit,
        },
      };
    }
    if (sub === "get") {
      const flags = parseFlags(rest);
      const articleId = flags.positionals[0] ?? flags.getOne("id", "article-id", "articleId");
      if (!articleId) throw new Error("缺少文章 ID，用法：intel articles get <articleId>");
      return {
        action: "articles.get",
        params: { articleId },
      };
    }
    throw new Error(`未知 articles 子命令：${sub}。支持：search、get`);
  }

  if (resource === "reports") {
    if (!sub || sub === "-h" || sub === "--help") return { help: true };
    if (sub === "list") {
      const flags = parseFlags(rest);
      const limitRaw = flags.getOne("limit");
      const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
      if (limit !== undefined && !Number.isFinite(limit)) {
        throw new Error(`--limit 必须是数字，收到：${limitRaw}`);
      }
      return {
        action: "reports.list",
        params: { limit },
      };
    }
    if (sub === "pull" || sub === "get") {
      const flags = parseFlags(rest);
      const reportId = flags.positionals[0] ?? flags.getOne("id", "report-id", "reportId");
      if (!reportId) throw new Error("缺少报告 ID，用法：intel reports pull <reportId>");
      return {
        action: "reports.pull",
        params: { reportId },
      };
    }
    if (sub === "create" || sub === "save") {
      const flags = parseFlags(rest);
      return {
        action: "reports.create",
        params: {
          file: flags.getOne("file", "f"),
          title: flags.getOne("title", "t"),
          reportType: flags.getOne("type", "report-type", "reportType"),
          documentIds: splitListValues(flags.getAll("docs", "doc", "document-ids", "documentIds")),
        },
      };
    }
    if (sub === "update" || sub === "push") {
      const flags = parseFlags(rest);
      const reportId = flags.positionals[0] ?? flags.getOne("id", "report-id", "reportId");
      if (!reportId) {
        throw new Error("缺少报告 ID，用法：intel reports update <reportId> --file <path>");
      }
      return {
        action: "reports.update",
        params: {
          reportId,
          file: flags.getOne("file", "f"),
          title: flags.getOne("title", "t"),
          editInstruction: flags.getOne("instruction", "edit-instruction", "editInstruction", "m"),
        },
      };
    }
    throw new Error(`未知 reports 子命令：${sub}。支持：list、pull、create、update`);
  }

  throw new Error(`未知 intel 子命令：${resource}。\n${INTEL_CLI_HELP}`);
}

interface FlagBag {
  positionals: string[];
  getOne(...names: string[]): string | undefined;
  getAll(...names: string[]): string[];
}

function parseFlags(tokens: string[]): FlagBag {
  const map = new Map<string, string[]>();
  const positionals: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === "--") {
      positionals.push(...tokens.slice(i + 1));
      break;
    }
    if (token.startsWith("--") && token.length > 2) {
      const body = token.slice(2);
      const eq = body.indexOf("=");
      if (eq >= 0) {
        const key = body.slice(0, eq);
        const value = body.slice(eq + 1);
        pushFlag(map, key, value);
      } else {
        const next = tokens[i + 1];
        if (next === undefined || (next.startsWith("--") && next.length > 2)) {
          throw new Error(`参数 --${body} 缺少取值`);
        }
        pushFlag(map, body, next);
        i += 1;
      }
      continue;
    }
    if (token.startsWith("-") && token.length === 2) {
      const key = token.slice(1);
      const next = tokens[i + 1];
      if (next === undefined) {
        throw new Error(`参数 -${key} 缺少取值`);
      }
      pushFlag(map, key, next);
      i += 1;
      continue;
    }
    positionals.push(token);
  }

  return {
    positionals,
    getOne(...names: string[]) {
      for (const name of names) {
        const list = map.get(name);
        if (list?.length) return list[list.length - 1];
      }
      return undefined;
    },
    getAll(...names: string[]) {
      const collected: string[] = [];
      for (const name of names) {
        const list = map.get(name);
        if (list?.length) collected.push(...list);
      }
      return collected;
    },
  };
}

function pushFlag(map: Map<string, string[]>, key: string, value: string) {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}

function splitListValues(values: string[]): string[] {
  const result: string[] = [];
  for (const item of values) {
    for (const part of item.split(",")) {
      const trimmed = part.trim();
      if (trimmed) result.push(trimmed);
    }
  }
  return [...new Set(result)];
}
