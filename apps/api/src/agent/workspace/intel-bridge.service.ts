import { randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { forwardRef, Inject, Injectable } from "@nestjs/common";
import { createId } from "../../common/id";
import { PostgresService } from "../../data/postgres.service";
import { ReportsService } from "../../reports/reports.service";
import { REPORT_TYPES, ReportType } from "../../reports/reports.types";
import { DEFAULT_TENANT_ID } from "../../tenants/tenant.types";
import { IntelActionName, INTEL_CLI_HELP, parseIntelArgs } from "./intel-command-parser";
import { sanitizeWorkspaceSegment, WorkspacePathGuard } from "./workspace-guard";

// Linux sockaddr_un.sun_path is 108 bytes (107 + NUL); macOS is 104 bytes (103 + NUL).
export const MAX_UDS_SOCKET_PATH_BYTES = 100;

export interface IntelBridgeRunContext {
  tenantId: string;
  userId?: string;
  conversationId?: string;
  canWriteReports: boolean;
  workspaceDir: string;
  bridgeDir?: string;
  guard: WorkspacePathGuard;
  getModel?: () => string;
  onReportSaved?: (report: { id: string; title: string; action: "create" | "update" }) => void;
}

export interface IntelBridgeActionResult {
  action: IntelActionName;
  output: string;
  summary: string;
  data: Record<string, unknown>;
}

export interface OpenRunBridgeOptions {
  transport?: "uds" | "http";
  /** Optional directory where the UDS socket file should be created (e.g. session bridge mount). */
  socketDir?: string;
  /** Bind address for ephemeral HTTP bridge (default 127.0.0.1). */
  httpBindHost?: string;
  /** Hostname container clients use to reach the HTTP bridge (default host.containers.internal). */
  httpConnectHost?: string;
}

export interface RunBridgeHandle {
  transport: "uds" | "http";
  socketPath?: string;
  socketFileName?: string;
  bridgeUrl?: string;
  token: string;
  getLastResult(): { action: IntelActionName; summary: string } | null;
  close(): Promise<void>;
}

/**
 * Multi-tenant domain bridge between sandboxed workspace/CLI tools and PostgreSQL + ReportsService.
 * Never exposes DB credentials to child processes; all SQL queries & write checks happen in-process
 * bound strictly to `runContext.tenantId`, `userId`, and `canWriteReports`.
 */
@Injectable()
export class IntelBridgeService {
  constructor(
    private readonly db: PostgresService,
    @Inject(forwardRef(() => ReportsService))
    private readonly reports: ReportsService,
  ) {}

  async runIntelArgv(
    runContext: IntelBridgeRunContext,
    argv: string[],
  ): Promise<IntelBridgeActionResult | { help: true; output: string }> {
    const parsed = parseIntelArgs(argv);
    if ("help" in parsed) {
      return { help: true, output: INTEL_CLI_HELP };
    }
    return this.executeAction(runContext, parsed.action, parsed.params);
  }

  async executeAction(
    runContext: IntelBridgeRunContext,
    action: IntelActionName,
    params: Record<string, unknown>,
  ): Promise<IntelBridgeActionResult> {
    const tenantId = runContext.tenantId || DEFAULT_TENANT_ID;
    switch (action) {
      case "groups":
        return this.listGroups(tenantId, runContext);
      case "sources":
        return this.listSources(tenantId, params, runContext);
      case "articles.search":
        return this.searchArticles(tenantId, params, runContext);
      case "articles.get":
        return this.getArticle(tenantId, requireString(params, "articleId"), runContext);
      case "reports.list":
        return this.listReports(tenantId, params, runContext);
      case "reports.pull":
        return this.pullReport(tenantId, requireString(params, "reportId"), runContext);
      case "reports.create":
        return this.createReport(tenantId, params, runContext);
      case "reports.update":
        return this.updateReport(tenantId, params, runContext);
      default:
        throw new Error(`未知 intel 动作：${String(action)}`);
    }
  }

  /**
   * Opens a short-lived IPC server bound to a single run's scoped context.
   * - `uds`: Unix Domain Socket (used by Linux Docker/Podman `--network=none`).
   * - `http`: Ephemeral random-port HTTP loopback server with 256-bit Bearer token (used by macOS Podman/Docker VM).
   */
  async openRunBridge(
    runContext: IntelBridgeRunContext,
    options: OpenRunBridgeOptions = {},
  ): Promise<RunBridgeHandle> {
    const transport = options.transport ?? "uds";
    const token = randomBytes(32).toString("hex");
    const tokenBuf = Buffer.from(token, "utf8");

    let lastResult: { action: IntelActionName; summary: string } | null = null;
    const server = http.createServer(async (req, res) => {
      try {
        if (req.method !== "POST" || req.url !== "/rpc") {
          writeJson(res, 404, { ok: false, error: "Not found" });
          return;
        }
        const auth = req.headers.authorization ?? "";
        const prefix = "Bearer ";
        const supplied = auth.startsWith(prefix) ? Buffer.from(auth.slice(prefix.length), "utf8") : Buffer.alloc(0);
        if (supplied.length !== tokenBuf.length || !timingSafeEqual(supplied, tokenBuf)) {
          writeJson(res, 401, { ok: false, error: "未授权的 bridge 请求" });
          return;
        }
        const body = await readJsonBody(req);
        const argv = Array.isArray(body.argv) ? body.argv.map((item) => String(item)) : [];
        const result = await this.runIntelArgv(runContext, argv);
        if (!("help" in result)) {
          lastResult = { action: result.action, summary: result.summary };
        }
        writeJson(res, 200, { ok: true, result });
      } catch (error) {
        writeJson(res, 400, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });

    if (transport === "http") {
      const bindHost = options.httpBindHost?.trim() || "127.0.0.1";
      const connectHost = options.httpConnectHost?.trim() || "host.containers.internal";
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, bindHost, () => {
          server.off("error", reject);
          resolve();
        });
      });
      const address = server.address() as AddressInfo | null;
      if (!address || typeof address.port !== "number") {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        throw new Error("无法分配临时 HTTP Bridge 端口");
      }
      const bridgeUrl = `http://${connectHost}:${address.port}/rpc`;
      let closed = false;
      return {
        transport: "http",
        bridgeUrl,
        token,
        getLastResult: () => lastResult,
        close: async () => {
          if (closed) return;
          closed = true;
          await new Promise<void>((resolve) => server.close(() => resolve()));
        },
      };
    }

    const shortId = randomBytes(6).toString("hex");
    const socketDir = options.socketDir?.trim() || os.tmpdir();
    const socketFileName = `${shortId}.sock`;
    const socketPath = path.join(socketDir, socketFileName);
    const socketPathBytes = Buffer.byteLength(socketPath, "utf8");
    if (socketPathBytes > MAX_UDS_SOCKET_PATH_BYTES) {
      throw new Error(
        `Unix Domain Socket 路径过长（${socketPathBytes} 字节，上限 ${MAX_UDS_SOCKET_PATH_BYTES} 字节）：${socketPath}`,
      );
    }
    await fs.mkdir(socketDir, { recursive: true, mode: 0o700 });
    await fs.rm(socketPath, { force: true }).catch(() => undefined);

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    await fs.chmod(socketPath, 0o600).catch(() => undefined);

    let closed = false;
    return {
      transport: "uds",
      socketPath,
      socketFileName,
      token,
      getLastResult: () => lastResult,
      close: async () => {
        if (closed) return;
        closed = true;
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await fs.rm(socketPath, { force: true }).catch(() => undefined);
      },
    };
  }

  private async listGroups(tenantId: string, ctx: IntelBridgeRunContext): Promise<IntelBridgeActionResult> {
    const result = await this.db.query<{
      id: string;
      name: string;
      description: string;
      color: string;
      source_count: number;
    }>(
      `SELECT g.id, g.name, g.description, g.color, count(ts.id)::int AS source_count
       FROM source_groups g
       LEFT JOIN tenant_sources ts ON ts.group_id = g.id AND ts.tenant_id = $1
       WHERE g.tenant_id = $1
       GROUP BY g.id ORDER BY g.name`,
      [tenantId],
    );
    const groups = result.rows;
    await writeWorkspaceFile(ctx.workspaceDir, "meta/groups.json", JSON.stringify({ groups }, null, 2));

    const lines = groups.length
      ? [
          `共找到 ${groups.length} 个分组（已同步至 meta/groups.json）：`,
          ...groups.map((g) => `- ${g.id} | ${g.name} | 公众号 ${g.source_count} 个${g.description ? ` | ${g.description}` : ""}`),
        ]
      : ["当前工作空间暂无公众号分组。"];

    return {
      action: "groups",
      output: lines.join("\n"),
      summary: `找到 ${groups.length} 个分组`,
      data: { groups, file: "meta/groups.json" },
    };
  }

  private async listSources(
    tenantId: string,
    params: Record<string, unknown>,
    ctx: IntelBridgeRunContext,
  ): Promise<IntelBridgeActionResult> {
    const groupIds = stringArray(params.groupIds, 50);
    const name = optionalString(params.name);
    const values: unknown[] = [tenantId];
    const where: string[] = ["ts.tenant_id = $1"];
    if (groupIds.length) {
      values.push(groupIds);
      where.push(`ts.group_id=ANY($${values.length}::varchar[])`);
    }
    if (name) {
      values.push(`%${name}%`);
      where.push(`COALESCE(NULLIF(ts.alias_name, ''), s.name) ILIKE $${values.length}`);
    }
    const result = await this.db.query<{
      id: string;
      name: string;
      group_id: string | null;
      group_name: string | null;
      enabled: boolean;
      article_count: number;
    }>(
      `SELECT s.id,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS name,
              ts.group_id,
              g.name AS group_name,
              ts.enabled,
              (SELECT count(*)::int FROM documents d
               WHERE d.source_id = s.id
                 AND (d.owner_tenant_id = $1 OR d.owner_tenant_id IS NULL)
                 AND NOT EXISTS (
                   SELECT 1 FROM tenant_document_exclusions ex
                   WHERE ex.tenant_id = $1 AND ex.document_id = d.id
                 )) AS article_count
       FROM tenant_sources ts
       JOIN sources s ON s.id = ts.source_id
       LEFT JOIN source_groups g ON g.id = ts.group_id AND g.tenant_id = $1
       WHERE ${where.join(" AND ")}
       ORDER BY ts.enabled DESC, COALESCE(NULLIF(ts.alias_name, ''), s.name) LIMIT 100`,
      values,
    );
    const sources = result.rows;
    await writeWorkspaceFile(ctx.workspaceDir, "meta/sources.json", JSON.stringify({ sources }, null, 2));

    const lines = sources.length
      ? [
          `共找到 ${sources.length} 个公众号（已同步至 meta/sources.json）：`,
          ...sources.map(
            (s) =>
              `- ${s.id} | ${s.name} | 分组：${s.group_name ?? "未分组"}${s.group_id ? ` (${s.group_id})` : ""} | 文章 ${s.article_count} 篇 | ${s.enabled ? "启用" : "停用"}`,
          ),
        ]
      : ["未找到符合条件的公众号。"];

    return {
      action: "sources",
      output: lines.join("\n"),
      summary: `找到 ${sources.length} 个公众号`,
      data: { sources, file: "meta/sources.json" },
    };
  }

  private async searchArticles(
    tenantId: string,
    params: Record<string, unknown>,
    ctx: IntelBridgeRunContext,
  ): Promise<IntelBridgeActionResult> {
    const groupIds = stringArray(params.groupIds, 50);
    const sourceIds = stringArray(params.sourceIds, 100);
    const publishedAfter = optionalIsoDate(params.publishedAfter, "publishedAfter");
    const publishedBefore = optionalIsoDate(params.publishedBefore, "publishedBefore");
    const keyword = optionalString(params.keyword);
    const rawLimit = typeof params.limit === "number" ? params.limit : 30;
    const limit = Math.min(Math.max(Math.trunc(rawLimit), 1), 100);

    const values: unknown[] = [tenantId];
    const where: string[] = [
      "d.status='ready'",
      "(d.owner_tenant_id = $1 OR (d.owner_tenant_id IS NULL AND ts.id IS NOT NULL))",
      "NOT EXISTS (SELECT 1 FROM tenant_document_exclusions ex WHERE ex.tenant_id = $1 AND ex.document_id = d.id)",
    ];
    const add = (value: unknown) => {
      values.push(value);
      return `$${values.length}`;
    };
    if (groupIds.length) where.push(`ts.group_id=ANY(${add(groupIds)}::varchar[])`);
    if (sourceIds.length) where.push(`d.source_id=ANY(${add(sourceIds)}::varchar[])`);
    if (publishedAfter) where.push(`d.published_at>=${add(publishedAfter)}`);
    if (publishedBefore) where.push(`d.published_at<=${add(publishedBefore)}`);
    if (keyword) {
      const parameter = add(`%${keyword}%`);
      where.push(`(d.title ILIKE ${parameter} OR d.content_markdown ILIKE ${parameter} OR d.summary ILIKE ${parameter})`);
    }
    const limitParameter = add(limit);

    const result = await this.db.query<{
      id: string;
      title: string;
      author: string | null;
      canonical_url: string;
      published_at: string | Date | null;
      source_id: string;
      source_name: string;
      group_id: string | null;
      group_name: string | null;
      summary: string | null;
      content_excerpt: string | null;
    }>(
      `SELECT d.id, d.title, d.author, d.canonical_url, d.published_at, s.id AS source_id,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS source_name,
              g.id AS group_id, g.name AS group_name,
              NULLIF(d.summary, '') AS summary,
              left(COALESCE(d.content_markdown, ''), 20000) AS content_excerpt
       FROM documents d
       JOIN sources s ON s.id = d.source_id
       LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
       LEFT JOIN source_groups g ON g.id = ts.group_id AND g.tenant_id = $1
       WHERE ${where.join(" AND ")}
       ORDER BY d.published_at DESC NULLS LAST, d.first_seen_at DESC
       LIMIT ${limitParameter}`,
      values,
    );

    const articles = result.rows;
    const indexRecords: Array<Record<string, unknown>> = [];

    await Promise.all(
      articles.map(async (article) => {
        const fileName = `${sanitizeWorkspaceSegment(article.id, "doc")}.md`;
        const relFile = `articles/${fileName}`;
        const publishedIso = toIsoString(article.published_at);
        const markdownDoc = renderArticleMarkdown({
          id: article.id,
          title: article.title,
          author: article.author,
          sourceName: article.source_name,
          groupName: article.group_name,
          publishedAt: publishedIso,
          canonicalUrl: article.canonical_url,
          summary: article.summary,
          body: article.content_excerpt ?? "",
        });
        await writeWorkspaceFile(ctx.workspaceDir, relFile, markdownDoc);
        indexRecords.push({
          id: article.id,
          title: article.title,
          source_id: article.source_id,
          source_name: article.source_name,
          group_id: article.group_id,
          group_name: article.group_name,
          published_at: publishedIso,
          canonical_url: article.canonical_url,
          summary: (article.summary ?? article.content_excerpt ?? "").replace(/\s+/g, " ").slice(0, 220),
          file: relFile,
        });
      }),
    );

    const jsonl = indexRecords.map((record) => JSON.stringify(record)).join("\n");
    await writeWorkspaceFile(ctx.workspaceDir, "articles/index.jsonl", jsonl ? `${jsonl}\n` : "");

    const lines = articles.length
      ? [
          `共找到 ${articles.length} 篇文章（已物化至 articles/<id>.md，索引已写入 articles/index.jsonl）：`,
          ...articles.map((article, idx) => {
            const relFile = `articles/${sanitizeWorkspaceSegment(article.id, "doc")}.md`;
            const datePart = formatShortDate(article.published_at);
            const snippet = (article.summary ?? article.content_excerpt ?? "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 140);
            return `${idx + 1}. [${article.id}] ${datePart} | ${article.source_name}${article.group_name ? `(${article.group_name})` : ""} | ${article.title}\n   文件: ${relFile} | 链接: ${article.canonical_url}\n   摘要: ${snippet || "（无摘要，可 read 文件查看正文）"}`;
          }),
        ]
      : ["未检索到符合条件的已入库文章（articles/index.jsonl 已更新为空）。"];

    return {
      action: "articles.search",
      output: lines.join("\n"),
      summary: `找到 ${articles.length} 篇文章`,
      data: { count: articles.length, indexFile: "articles/index.jsonl" },
    };
  }

  private async getArticle(
    tenantId: string,
    articleId: string,
    ctx: IntelBridgeRunContext,
  ): Promise<IntelBridgeActionResult> {
    const result = await this.db.query<{
      id: string;
      title: string;
      author: string | null;
      canonical_url: string;
      published_at: string | Date | null;
      source_name: string;
      group_name: string | null;
      summary: string | null;
      content_markdown: string | null;
    }>(
      `SELECT d.id, d.title, d.author, d.canonical_url, d.published_at,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS source_name,
              g.name AS group_name,
              NULLIF(d.summary, '') AS summary,
              left(COALESCE(d.content_markdown, ''), 120000) AS content_markdown
       FROM documents d
       JOIN sources s ON s.id = d.source_id
       LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
       LEFT JOIN source_groups g ON g.id = ts.group_id AND g.tenant_id = $1
       WHERE d.id = $2
         AND (d.owner_tenant_id = $1 OR (d.owner_tenant_id IS NULL AND ts.id IS NOT NULL))
         AND NOT EXISTS (
           SELECT 1 FROM tenant_document_exclusions ex
           WHERE ex.tenant_id = $1 AND ex.document_id = d.id
         )`,
      [tenantId, articleId],
    );
    if (!result.rowCount) throw new Error(`文章不存在或无权访问：${articleId}`);
    const row = result.rows[0];
    const relFile = `articles/${sanitizeWorkspaceSegment(row.id, "doc")}.md`;
    const markdownDoc = renderArticleMarkdown({
      id: row.id,
      title: row.title,
      author: row.author,
      sourceName: row.source_name,
      groupName: row.group_name,
      publishedAt: toIsoString(row.published_at),
      canonicalUrl: row.canonical_url,
      summary: row.summary,
      body: row.content_markdown ?? "",
    });
    await writeWorkspaceFile(ctx.workspaceDir, relFile, markdownDoc);
    const lineCount = markdownDoc.split("\n").length;

    return {
      action: "articles.get",
      output: `已将完整文章物化到 ${relFile}（共 ${lineCount} 行，${markdownDoc.length} 字符）。\n标题：${row.title}\n来源：${row.source_name}\n链接：${row.canonical_url}\n请使用 read("${relFile}") 分页阅读全文。`,
      summary: `已物化《${row.title.slice(0, 60)}》`,
      data: { id: row.id, title: row.title, file: relFile, lines: lineCount },
    };
  }

  private async listReports(
    tenantId: string,
    params: Record<string, unknown>,
    ctx: IntelBridgeRunContext,
  ): Promise<IntelBridgeActionResult> {
    const rawLimit = typeof params.limit === "number" ? params.limit : 10;
    const limit = Math.min(Math.max(Math.trunc(rawLimit), 1), 20);
    const result = await this.reports.listReports(tenantId, limit);
    const reports = result.items.map((item) => ({
      id: item.id,
      title: item.title,
      report_type: item.report_type,
      status: item.status,
      updated_at: item.updated_at,
      created_at: item.created_at,
    }));
    await writeWorkspaceFile(ctx.workspaceDir, "reports/index.json", JSON.stringify({ reports }, null, 2));

    const lines = reports.length
      ? [
          `共找到 ${reports.length} 份已归档报告（已同步至 reports/index.json）：`,
          ...reports.map(
            (r) =>
              `- ${r.id} | [${r.report_type}] ${r.title} | 状态：${r.status} | 更新于 ${formatShortDate(r.updated_at ?? r.created_at)}`,
          ),
        ]
      : ["当前工作空间暂无已归档报告。"];

    return {
      action: "reports.list",
      output: lines.join("\n"),
      summary: `找到 ${reports.length} 份报告`,
      data: { reports, file: "reports/index.json" },
    };
  }

  private async pullReport(
    tenantId: string,
    reportId: string,
    ctx: IntelBridgeRunContext,
  ): Promise<IntelBridgeActionResult> {
    const report = (await this.reports.getReport(tenantId, reportId)) as {
      id: string;
      title: string;
      report_type: string;
      content_markdown: string;
      status: string;
      updated_at?: string;
    };
    const relFile = `reports/${sanitizeWorkspaceSegment(report.id, "rpt")}.md`;
    const body = report.content_markdown ?? "";
    await writeWorkspaceFile(ctx.workspaceDir, relFile, body);
    const lineCount = body ? body.split("\n").length : 0;

    return {
      action: "reports.pull",
      output: `已拉取报告到 ${relFile}（共 ${lineCount} 行，${body.length} 字符）。\nID：${report.id}\n标题：${report.title}\n类型：${report.report_type}\n请使用 read("${relFile}") 查看并使用 edit("${relFile}", ...) 进行局部修订。`,
      summary: `已拉取《${report.title.slice(0, 60)}》`,
      data: { id: report.id, title: report.title, file: relFile, lines: lineCount },
    };
  }

  private async createReport(
    tenantId: string,
    params: Record<string, unknown>,
    ctx: IntelBridgeRunContext,
  ): Promise<IntelBridgeActionResult> {
    if (!ctx.canWriteReports) {
      throw new Error("当前工作空间角色无权创建报告，仅支持情报检索与问答");
    }
    const filePath = requireString(params, "file");
    const title = optionalString(params.title, 300);
    const reportType = requireString(params, "reportType") as ReportType;
    if (!(REPORT_TYPES as readonly string[]).includes(reportType)) {
      throw new Error(`不支持的报告类型：${reportType}，仅支持 ${REPORT_TYPES.join("、")}`);
    }
    const documentIds = stringArray(params.documentIds, 100);

    const { absPath, relPath } = await ctx.guard.resolveWritePath(filePath);
    const contentMarkdown = (await fs.readFile(absPath, "utf8")).trim();
    if (!contentMarkdown) {
      throw new Error(`报告文件 ${relPath} 内容为空，请先使用 write 写入完整 Markdown 正文`);
    }

    const created = (await this.reports.createAgentReport(tenantId, {
      ...(title ? { title } : {}),
      reportType,
      contentMarkdown: contentMarkdown.slice(0, 200_000),
      documentIds,
      model: ctx.getModel?.() || undefined,
      createdByUserId: ctx.userId,
    })) as {
      id: string;
      title: string;
      report_type: string;
      content_markdown?: string;
      document_count: number;
      source_count: number;
    };

    const canonicalFile = `reports/${sanitizeWorkspaceSegment(created.id, "rpt")}.md`;
    await writeWorkspaceFile(ctx.workspaceDir, canonicalFile, created.content_markdown ?? contentMarkdown);
    ctx.onReportSaved?.({ id: created.id, title: created.title, action: "create" });

    return {
      action: "reports.create",
      output: `报告已成功保存到报告中心。\nreport_id: ${created.id}\n标题：${created.title}\n类型：${created.report_type}\n关联文章：${created.document_count} 篇（来源 ${created.source_count} 个）\n工作副本：${canonicalFile}`,
      summary: `已保存《${created.title.slice(0, 60)}》`,
      data: {
        id: created.id,
        title: created.title,
        report_type: created.report_type,
        file: canonicalFile,
      },
    };
  }

  private async updateReport(
    tenantId: string,
    params: Record<string, unknown>,
    ctx: IntelBridgeRunContext,
  ): Promise<IntelBridgeActionResult> {
    if (!ctx.canWriteReports) {
      throw new Error("当前工作空间角色无权编辑报告，仅支持情报检索与问答");
    }
    const reportId = requireString(params, "reportId");
    const filePath = requireString(params, "file");
    const title = optionalString(params.title, 300);
    const editInstruction = optionalString(params.editInstruction, 2000);

    const { absPath, relPath } = await ctx.guard.resolveWritePath(filePath);
    const contentMarkdown = (await fs.readFile(absPath, "utf8")).trim();
    if (!contentMarkdown) {
      throw new Error(`报告文件 ${relPath} 内容为空，无法保存更新`);
    }

    const updated = (await this.reports.updateReport(
      tenantId,
      reportId,
      {
        title,
        contentMarkdown: contentMarkdown.slice(0, 200_000),
        editInstruction,
      },
      "agent",
    )) as { id: string; title: string; report_type: string; content_markdown?: string };

    if (updated.content_markdown) {
      const canonicalFile = `reports/${sanitizeWorkspaceSegment(updated.id, "rpt")}.md`;
      await writeWorkspaceFile(ctx.workspaceDir, canonicalFile, updated.content_markdown);
    }

    ctx.onReportSaved?.({ id: updated.id, title: updated.title, action: "update" });

    return {
      action: "reports.update",
      output: `报告新版本已保存。\nreport_id: ${updated.id}\n标题：${updated.title}${editInstruction ? `\n修改说明：${editInstruction}` : ""}`,
      summary: `已更新《${updated.title.slice(0, 60)}》`,
      data: { id: updated.id, title: updated.title },
    };
  }
}

async function writeWorkspaceFile(workspaceDir: string, relPath: string, content: string): Promise<void> {
  const fullPath = path.join(workspaceDir, relPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, content, "utf8");
}

function renderArticleMarkdown(article: {
  id: string;
  title: string;
  author: string | null;
  sourceName: string;
  groupName: string | null;
  publishedAt: string | null;
  canonicalUrl: string;
  summary: string | null;
  body: string;
}): string {
  const metaLines = [
    "---",
    `id: ${article.id}`,
    `title: ${JSON.stringify(article.title)}`,
    `source: ${JSON.stringify(article.sourceName)}`,
    ...(article.groupName ? [`group: ${JSON.stringify(article.groupName)}`] : []),
    ...(article.author ? [`author: ${JSON.stringify(article.author)}`] : []),
    ...(article.publishedAt ? [`published_at: ${article.publishedAt}`] : []),
    `url: ${article.canonicalUrl}`,
    "---",
    "",
    `# ${article.title}`,
    "",
  ];
  if (article.summary) {
    metaLines.push("## 摘要", "", article.summary.trim(), "");
  }
  metaLines.push("## 正文", "", article.body.trim() || "（暂无正文内容）", "");
  return metaLines.join("\n");
}

function requireString(input: Record<string, unknown>, key: string, maxLength = 12000): string {
  const value = input[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`参数 ${key} 不能为空`);
  }
  return value.trim().slice(0, maxLength);
}

function optionalString(value: unknown, maxLength = 12000): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, maxLength) : undefined;
}

function stringArray(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
        .map((item) => item.trim()),
    ),
  ].slice(0, max);
}

function optionalIsoDate(value: unknown, field: string): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`${field} 必须是合法的 ISO 8601 时间，例如 2026-08-01T00:00:00+08:00`);
  }
  return date.toISOString();
}

function toIsoString(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function formatShortDate(value: string | Date | null | undefined): string {
  const iso = toIsoString(value);
  if (!iso) return "未知时间";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(iso));
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 256 * 1024) {
        reject(new Error("Bridge 请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve((text ? JSON.parse(text) : {}) as Record<string, unknown>);
      } catch {
        reject(new Error("Bridge 请求体不是有效 JSON"));
      }
    });
    req.on("error", reject);
  });
}

function writeJson(res: http.ServerResponse, status: number, payload: unknown) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}
