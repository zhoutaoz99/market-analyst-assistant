import { Injectable } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";
import { LlmToolDefinition } from "../llm/llm.service";
import { ReportsService } from "../reports/reports.service";
import { REPORT_TYPES, ReportType } from "../reports/reports.types";

type ToolInput = Record<string, unknown>;

@Injectable()
export class AgentToolsService {
  readonly definitions: LlmToolDefinition[] = [
    tool("list_groups", "查询所有公众号分组及每组的公众号数量。", {}),
    tool("list_sources", "查询公众号。可按分组 ID 或公众号名称关键词筛选。", {
      groupIds: { type: "array", items: { type: "string" } },
      name: { type: "string", description: "公众号名称关键词" },
    }),
    tool("search_articles", "按分组、公众号、时间段和关键词查询文章。生成报告前必须调用；返回文章 ID、摘要、正文节选和链接。", {
      groupIds: { type: "array", items: { type: "string" } },
      sourceIds: { type: "array", items: { type: "string" } },
      publishedAfter: { type: "string", description: "ISO 8601 起始时间，包含边界" },
      publishedBefore: { type: "string", description: "ISO 8601 结束时间，包含边界" },
      keyword: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: 30 },
    }),
    tool("get_article", "按文章 ID 读取一篇文章的完整 Markdown 正文。", {
      articleId: { type: "string" },
    }, ["articleId"]),
    tool("list_reports", "查询最近的已归档报告，用于定位用户希望继续编辑的报告。", {
      limit: { type: "integer", minimum: 1, maximum: 20 },
    }),
    tool("get_report", "读取一份报告的完整 Markdown 内容。", {
      reportId: { type: "string" },
    }, ["reportId"]),
    tool("create_report", "将最终 Markdown 保存到报告中心。生成日报或周报时必须调用。documentIds 应填写引用过的文章 ID。", {
      title: { type: "string" },
      reportType: { type: "string", enum: ["daily", "weekly", "monthly"] },
      contentMarkdown: { type: "string" },
      documentIds: { type: "array", items: { type: "string" } },
    }, ["title", "reportType", "contentMarkdown", "documentIds"]),
    tool("update_report", "在已有报告基础上保存编辑后的完整 Markdown；只有用户要求微调或编辑时调用。", {
      reportId: { type: "string" },
      title: { type: "string" },
      contentMarkdown: { type: "string" },
      editInstruction: { type: "string" },
    }, ["reportId", "contentMarkdown"]),
  ];

  constructor(private readonly db: PostgresService, private readonly reports: ReportsService) {}

  async execute(name: string, input: ToolInput, model: string) {
    switch (name) {
      case "list_groups": return this.listGroups();
      case "list_sources": return this.listSources(input);
      case "search_articles": return this.searchArticles(input);
      case "get_article": return this.getArticle(requireString(input, "articleId"));
      case "list_reports": return this.listReports(input);
      case "get_report": return this.reports.getReport(requireString(input, "reportId"));
      case "create_report": return this.createReport(input, model);
      case "update_report": return this.updateReport(input);
      default: throw new Error(`未知工具：${name}`);
    }
  }

  private async listGroups() {
    const result = await this.db.query(
      `SELECT g.id,g.name,g.description,g.color,count(s.id)::int AS source_count
       FROM source_groups g LEFT JOIN sources s
         ON s.group_id=g.id AND COALESCE(s.canonical_key, '') NOT LIKE 'rss_feed:%'
       GROUP BY g.id ORDER BY g.name`,
    );
    return { groups: result.rows };
  }

  private async listSources(input: ToolInput) {
    const groupIds = stringArray(input.groupIds, 50);
    const name = optionalString(input.name);
    const values: unknown[] = [];
    const where: string[] = ["COALESCE(s.canonical_key, '') NOT LIKE 'rss_feed:%'"];
    if (groupIds.length) {
      values.push(groupIds);
      where.push(`s.group_id=ANY($${values.length}::varchar[])`);
    }
    if (name) {
      values.push(`%${name}%`);
      where.push(`s.name ILIKE $${values.length}`);
    }
    const result = await this.db.query(
      `SELECT s.id,s.name,s.group_id,g.name AS group_name,s.enabled,
              (SELECT count(*)::int FROM documents d WHERE d.source_id=s.id) AS article_count
       FROM sources s LEFT JOIN source_groups g ON g.id=s.group_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY s.enabled DESC,s.name LIMIT 100`,
      values,
    );
    return { sources: result.rows };
  }

  private async searchArticles(input: ToolInput) {
    const groupIds = stringArray(input.groupIds, 50);
    const sourceIds = stringArray(input.sourceIds, 100);
    const publishedAfter = optionalIsoDate(input.publishedAfter, "publishedAfter");
    const publishedBefore = optionalIsoDate(input.publishedBefore, "publishedBefore");
    const keyword = optionalString(input.keyword);
    const rawLimit = typeof input.limit === "number" ? input.limit : 20;
    const limit = Math.min(Math.max(Math.trunc(rawLimit), 1), 30);
    const values: unknown[] = [];
    const where: string[] = ["d.status='ready'"];
    const add = (value: unknown) => { values.push(value); return `$${values.length}`; };
    if (groupIds.length) where.push(`s.group_id=ANY(${add(groupIds)}::varchar[])`);
    if (sourceIds.length) where.push(`d.source_id=ANY(${add(sourceIds)}::varchar[])`);
    if (publishedAfter) where.push(`d.published_at>=${add(publishedAfter)}`);
    if (publishedBefore) where.push(`d.published_at<=${add(publishedBefore)}`);
    if (keyword) {
      const parameter = add(`%${keyword}%`);
      where.push(`(d.title ILIKE ${parameter} OR d.content_markdown ILIKE ${parameter} OR d.summary ILIKE ${parameter})`);
    }
    const limitParameter = add(limit);
    const result = await this.db.query(
      `SELECT d.id,d.title,d.author,d.canonical_url,d.published_at,s.id AS source_id,
              s.name AS source_name,g.id AS group_id,g.name AS group_name,
              COALESCE(NULLIF(d.summary,''),left(d.content_markdown,2600)) AS content
       FROM documents d JOIN sources s ON s.id=d.source_id
       LEFT JOIN source_groups g ON g.id=s.group_id
       WHERE ${where.join(" AND ")}
       ORDER BY d.published_at DESC NULLS LAST,d.first_seen_at DESC
       LIMIT ${limitParameter}`,
      values,
    );
    return { count: result.rows.length, articles: result.rows };
  }

  private async getArticle(articleId: string) {
    const result = await this.db.query(
      `SELECT d.id,d.title,d.author,d.canonical_url,d.published_at,s.name AS source_name,
              g.name AS group_name,left(d.content_markdown,20000) AS content_markdown
       FROM documents d JOIN sources s ON s.id=d.source_id
       LEFT JOIN source_groups g ON g.id=s.group_id WHERE d.id=$1`,
      [articleId],
    );
    if (!result.rowCount) throw new Error("文章不存在");
    return result.rows[0];
  }

  private async listReports(input: ToolInput) {
    const rawLimit = typeof input.limit === "number" ? input.limit : 10;
    const result = await this.reports.listReports(Math.min(Math.max(Math.trunc(rawLimit), 1), 20));
    return { reports: result.items.map((item) => ({
      id: item.id,
      title: item.title,
      report_type: item.report_type,
      status: item.status,
      updated_at: item.updated_at,
      created_at: item.created_at,
    })) };
  }

  private createReport(input: ToolInput, model: string) {
    const reportType = requireString(input, "reportType") as ReportType;
    if (!(REPORT_TYPES as readonly string[]).includes(reportType)) throw new Error("不支持的报告类型");
    return this.reports.createAgentReport({
      title: requireString(input, "title"),
      reportType,
      contentMarkdown: requireString(input, "contentMarkdown", 200000),
      documentIds: stringArray(input.documentIds, 100),
      model,
    });
  }

  private updateReport(input: ToolInput) {
    return this.reports.updateReport(requireString(input, "reportId"), {
      title: optionalString(input.title),
      contentMarkdown: requireString(input, "contentMarkdown", 200000),
      editInstruction: optionalString(input.editInstruction),
    }, "agent");
  }
}

function tool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = [],
): LlmToolDefinition {
  return { type: "function", function: {
    name,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false },
  } };
}

function requireString(input: ToolInput, key: string, maxLength = 12000) {
  const value = input[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} 不能为空`);
  return value.trim().slice(0, maxLength);
}

function optionalString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 12000) : undefined;
}

function stringArray(value: unknown, max: number) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    .map((item) => item.trim()))].slice(0, max);
}

function optionalIsoDate(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`${field} 必须是 ISO 8601 时间`);
  return date.toISOString();
}
