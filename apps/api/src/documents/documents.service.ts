import { createHash } from "node:crypto";
import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";
import { WechatArticleFetcher } from "../fetchers/wechat/wechat-article-fetcher";
import { WechatArticleFetchError } from "../fetchers/wechat/wechat-article.types";
import { DEFAULT_TENANT_ID } from "../tenants/tenant.types";
import { ArticleSummaryService } from "./article-summary.service";
import { stripMarkdownImages } from "./content-formats";
import { ListDocumentsDto, ListTimelineDto } from "./documents.dto";

@Injectable()
export class DocumentsService {
  constructor(
    private readonly db: PostgresService,
    private readonly wechatFetcher: WechatArticleFetcher,
    private readonly articleSummaries: ArticleSummaryService,
  ) {}

  async importWechatArticles(tenantId: string, urls: string[], actorUserId?: string) {
    const results: Array<Record<string, unknown>> = new Array(urls.length);
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < urls.length) {
        const index = nextIndex++;
        const url = urls[index];
        try {
          const result = await this.importWechatArticle(tenantId, url, actorUserId);
          results[index] = { url, success: true, ...result };
        } catch (error) {
          const response = error instanceof HttpException ? error.getResponse() : null;
          const responseMessage = typeof response === "string"
            ? response
            : response && typeof response === "object" && "message" in response
              ? (response as { message?: string | string[] }).message
              : null;
          results[index] = {
            url,
            success: false,
            status_code: error instanceof HttpException ? error.getStatus() : 500,
            error: Array.isArray(responseMessage)
              ? responseMessage.join("；")
              : responseMessage || (error instanceof Error ? error.message : "导入失败"),
          };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, urls.length) }, worker));
    const succeeded = results.filter((result) => result.success).length;
    return {
      total: urls.length,
      succeeded,
      failed: urls.length - succeeded,
      results,
    };
  }

  async importWechatArticle(tenantId: string, url: string, actorUserId?: string) {
    let article;
    try {
      article = await this.wechatFetcher.fetch(url);
    } catch (error) {
      if (!(error instanceof WechatArticleFetchError)) throw error;
      if (error.kind === "invalid_url") throw new BadRequestException(error.message);
      if (error.kind === "not_found" || error.kind === "deleted") throw new NotFoundException(error.message);
      if (error.kind === "access_restricted") throw new ForbiddenException(error.message);
      throw new BadGatewayException(error.message);
    }

    const title = article.title.replace(/\s+/g, " ").trim();
    const contentHtml = article.contentHtml.trim();
    const contentMarkdown = stripMarkdownImages(article.contentMarkdown);
    const contentHash = `sha256:${createHash("sha256")
      .update(`${title}\n${contentHtml}\n${contentMarkdown}`).digest("hex")}`;
    const fallbackSourceId = createHash("sha256").update(article.canonicalUrl).digest("hex").slice(0, 24);
    const sourceCanonicalKey = `wechat_mp:${article.sourceIdentifier || `manual:${fallbackSourceId}`}`;

    const stored = await this.db.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [sourceCanonicalKey]);
      let source = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM sources
         WHERE canonical_key=$1 OR (platform='wechat_mp' AND lower(name)=lower($2))
         ORDER BY (canonical_key=$1) DESC, created_at LIMIT 1 FOR UPDATE`,
        [sourceCanonicalKey, article.sourceName],
      );
      if (!source.rowCount) {
        source = await client.query<{ id: string; name: string }>(
          `INSERT INTO sources(
             id, platform, name, canonical_key, enabled, priority, poll_interval_sec, next_poll_at
           ) VALUES($1,'wechat_mp',$2,$3,true,100,3600,now()) RETURNING id, name`,
          [createId("src"), article.sourceName, sourceCanonicalKey],
        );
      }
      const sourceId = source.rows[0].id;

      // Ensure source is linked to current tenant's workspace view
      await client.query(
        `INSERT INTO tenant_sources(id, tenant_id, source_id, enabled, priority, created_by_user_id)
         VALUES ($1, $2, $3, TRUE, 100, $4)
         ON CONFLICT (tenant_id, source_id) DO NOTHING`,
        [createId("tsrc"), tenantId, sourceId, actorUserId ?? null],
      );

      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${tenantId}:${article.canonicalUrl}`]);

      // 1. Check tenant-private document first
      const existingPrivate = await client.query<{
        id: string;
        content_hash: string | null;
        content_version: number;
        summary_status: string;
        summary_content_version: number | null;
      }>(
        `SELECT id, content_hash, content_version, summary_status, summary_content_version
         FROM documents WHERE owner_tenant_id=$1 AND canonical_url=$2 FOR UPDATE`,
        [tenantId, article.canonicalUrl],
      );

      // 2. If no private copy, check whether an identical shared document already exists
      const existingShared = !existingPrivate.rowCount
        ? await client.query<{
            id: string;
            content_hash: string | null;
            content_version: number;
            summary_status: string;
            summary_content_version: number | null;
          }>(
            `SELECT id, content_hash, content_version, summary_status, summary_content_version
             FROM documents WHERE owner_tenant_id IS NULL AND canonical_url=$1 FOR UPDATE`,
            [article.canonicalUrl],
          )
        : { rowCount: 0, rows: [] };

      const metadata = JSON.stringify({
        import_method: "manual_url",
        fetch_method: article.fetchMethod,
        source_identifier: article.sourceIdentifier ?? null,
      });

      let documentId: string;
      let outcome: "created" | "updated" | "duplicated";
      let contentVersion: number;
      let existingRow:
        | {
            id: string;
            content_hash: string | null;
            content_version: number;
            summary_status: string;
            summary_content_version: number | null;
          }
        | undefined;

      if (existingShared.rowCount) {
        // Un-exclude shared document for this tenant and reuse it without duplicating
        const shared = existingShared.rows[0];
        existingRow = shared;
        documentId = shared.id;
        contentVersion = shared.content_version;
        await client.query(
          "DELETE FROM tenant_document_exclusions WHERE tenant_id = $1 AND document_id = $2",
          [tenantId, documentId],
        );
        outcome = "duplicated";
      } else if (!existingPrivate.rowCount) {
        documentId = createId("doc");
        contentVersion = 1;
        await client.query(
          `INSERT INTO documents(
             id, source_id, owner_tenant_id, document_type, platform, title, author, canonical_url,
             published_at, content_html, content_markdown, content_hash, content_version,
             language, status, metadata
           ) VALUES($1,$2,$3,'article','wechat_mp',$4,$5,$6,$7,$8,$9,$10,1,'zh-CN','ready',$11::jsonb)`,
          [
            documentId,
            sourceId,
            tenantId,
            title,
            article.author || article.sourceName,
            article.canonicalUrl,
            article.publishedAt ?? null,
            contentHtml,
            contentMarkdown,
            contentHash,
            metadata,
          ],
        );
        outcome = "created";
      } else {
        const priv = existingPrivate.rows[0];
        existingRow = priv;
        documentId = priv.id;
        contentVersion = priv.content_version;
        if (priv.content_hash !== contentHash) {
          contentVersion += 1;
          await client.query(
            `UPDATE documents SET title=$2, author=$3, published_at=COALESCE($4,published_at),
               content_html=$5, content_markdown=$6, content_hash=$7, content_version=$8,
               status='ready', summary=NULL, summary_status='pending', summary_model=NULL,
               summary_generated_at=NULL, summary_content_version=NULL, summary_error=NULL,
               metadata=metadata || $9::jsonb, ingested_at=now(), updated_at=now()
             WHERE id=$1 AND owner_tenant_id=$10`,
            [
              documentId,
              title,
              article.author || article.sourceName,
              article.publishedAt ?? null,
              contentHtml,
              contentMarkdown,
              contentHash,
              contentVersion,
              metadata,
              tenantId,
            ],
          );
          outcome = "updated";
        } else {
          outcome = "duplicated";
        }
      }

      await client.query(
        `UPDATE sources SET last_document_at=COALESCE(
           GREATEST(last_document_at, $2::timestamptz), last_document_at, $2::timestamptz
         ), updated_at=now() WHERE id=$1`,
        [sourceId, article.publishedAt ?? null],
      );
      if (outcome !== "duplicated") {
        const eventId = createId("evt");
        const eventType = outcome === "created" ? "document.created" : "document.updated";
        await client.query(
          `INSERT INTO outbox_events(id,event_type,aggregate_id,payload)
           VALUES($1,$2,$3,$4::jsonb)`,
          [
            eventId,
            eventType,
            documentId,
            JSON.stringify({
              event_id: eventId,
              event_type: eventType,
              tenant_id: tenantId,
              document_id: documentId,
              source_id: sourceId,
              content_version: contentVersion,
              import_method: "manual_url",
              occurred_at: new Date().toISOString(),
            }),
          ],
        );
      }
      const needsSummary =
        outcome !== "duplicated" ||
        existingRow?.summary_status !== "ready" ||
        existingRow?.summary_content_version !== contentVersion;
      return { documentId, outcome, contentVersion, needsSummary };
    });

    const summaryGeneration = stored.needsSummary
      ? await this.articleSummaries.generateAndStore({
          documentId: stored.documentId,
          contentVersion: stored.contentVersion,
          title,
          contentMarkdown,
        })
      : "ready";

    return {
      outcome: stored.outcome,
      fetch_method: article.fetchMethod,
      summary_generation: summaryGeneration,
      document: await this.get(tenantId, stored.documentId),
    };
  }

  async listForReport(
    tenantId: string,
    publishedAfter: string,
    groupIds: string[],
    limit: number,
    publishedBefore?: string,
  ) {
    const values: unknown[] = [tenantId, publishedAfter];
    const beforeClause = publishedBefore
      ? `AND d.published_at <= $${values.push(publishedBefore)}`
      : "";
    const groupClause = groupIds.length
      ? `AND ts.group_id = ANY($${values.push(groupIds)}::varchar[])`
      : "";
    const limitParam = `$${values.push(Math.min(Math.max(limit, 1), 100))}`;
    const result = await this.db.query(
      `SELECT d.id, d.title, d.author, d.canonical_url, d.published_at, d.content_markdown,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS source_name,
              ts.group_id, g.name AS group_name
       FROM documents d
       JOIN sources s ON s.id = d.source_id
       LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
       LEFT JOIN source_groups g ON g.id = ts.group_id AND g.tenant_id = $1
       WHERE (d.owner_tenant_id = $1 OR (d.owner_tenant_id IS NULL AND ts.id IS NOT NULL))
         AND NOT EXISTS (
           SELECT 1 FROM tenant_document_exclusions ex
           WHERE ex.tenant_id = $1 AND ex.document_id = d.id
         )
         AND d.published_at >= $2 ${beforeClause} ${groupClause}
       ORDER BY d.published_at DESC, d.first_seen_at DESC
       LIMIT ${limitParam}`,
      values,
    );
    return result.rows;
  }

  async list(tenantId: string, query: ListDocumentsDto) {
    const values: unknown[] = [tenantId];
    const where: string[] = [
      `(d.owner_tenant_id = $1 OR (d.owner_tenant_id IS NULL AND ts.id IS NOT NULL))`,
      `NOT EXISTS (SELECT 1 FROM tenant_document_exclusions ex WHERE ex.tenant_id = $1 AND ex.document_id = d.id)`,
    ];
    const add = (value: unknown) => {
      values.push(value);
      return `$${values.length}`;
    };
    if (query.source_id) where.push(`d.source_id=${add(query.source_id)}`);
    if (query.group_id) where.push(`ts.group_id=${add(query.group_id)}`);
    if (query.summary_status) where.push(`d.summary_status=${add(query.summary_status)}`);
    if (query.search) {
      const p = add(`%${query.search}%`);
      where.push(`(d.title ILIKE ${p} OR d.content_markdown ILIKE ${p} OR COALESCE(NULLIF(ts.alias_name, ''), s.name) ILIKE ${p})`);
    }
    if (query.published_after) where.push(`d.published_at>=${add(query.published_after)}`);
    if (query.published_before) where.push(`d.published_at<=${add(query.published_before)}`);
    const clause = `WHERE ${where.join(" AND ")}`;
    const countValues = [...values];
    const limitParam = add(query.limit);
    const offsetParam = add(query.offset);
    const [items, total] = await Promise.all([
      this.db.query(
        `SELECT d.id, d.source_id, d.document_type, d.platform, d.title, d.author,
                d.canonical_url, d.published_at, d.first_seen_at, d.content_version,
                d.status, d.summary, d.summary_status, d.summary_model,
                d.summary_generated_at, d.summary_error,
                left(d.content_markdown, 240) AS excerpt,
                COALESCE(NULLIF(ts.alias_name, ''), s.name) AS source_name,
                ts.group_id, g.name AS group_name, g.color AS group_color
         FROM documents d
         JOIN sources s ON s.id = d.source_id
         LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
         LEFT JOIN source_groups g ON g.id = ts.group_id AND g.tenant_id = $1
         ${clause}
         ORDER BY d.published_at DESC NULLS LAST, d.first_seen_at DESC
         LIMIT ${limitParam} OFFSET ${offsetParam}`,
        values,
      ),
      this.db.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM documents d
         JOIN sources s ON s.id = d.source_id
         LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
         ${clause}`,
        countValues,
      ),
    ]);
    const totalCount = Number(total.rows[0]?.count ?? 0);
    return {
      items: items.rows,
      total: totalCount,
      next_cursor: query.offset + query.limit < totalCount ? String(query.offset + query.limit) : null,
    };
  }

  async timeline(tenantId: string, sourceId: string, query: ListTimelineDto) {
    const source = await this.db.query(
      `SELECT s.id,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS name,
              s.platform,
              ts.group_id,
              g.name AS group_name,
              g.color AS group_color,
              (SELECT count(*)::int FROM documents d
               WHERE d.source_id = s.id
                 AND (d.owner_tenant_id = $1 OR d.owner_tenant_id IS NULL)
                 AND NOT EXISTS (
                   SELECT 1 FROM tenant_document_exclusions ex
                   WHERE ex.tenant_id = $1 AND ex.document_id = d.id
                 )) AS document_count
       FROM tenant_sources ts
       JOIN sources s ON s.id = ts.source_id
       LEFT JOIN source_groups g ON g.id = ts.group_id AND g.tenant_id = $1
       WHERE ts.tenant_id = $1 AND ts.source_id = $2`,
      [tenantId, sourceId],
    );
    if (!source.rowCount) throw new NotFoundException("公众号不存在");

    const items = await this.db.query(
      `SELECT d.id, d.source_id, d.title, d.author, d.canonical_url, d.published_at,
              d.first_seen_at, d.content_version, d.summary, d.summary_status,
              d.summary_model, d.summary_generated_at, d.summary_error,
              left(d.content_markdown, 240) AS excerpt,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS source_name
       FROM documents d
       JOIN sources s ON s.id = d.source_id
       JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
       WHERE d.source_id = $2
         AND (d.owner_tenant_id = $1 OR d.owner_tenant_id IS NULL)
         AND NOT EXISTS (
           SELECT 1 FROM tenant_document_exclusions ex
           WHERE ex.tenant_id = $1 AND ex.document_id = d.id
         )
       ORDER BY COALESCE(d.published_at, d.first_seen_at) DESC, d.first_seen_at DESC
       LIMIT $3 OFFSET $4`,
      [tenantId, sourceId, query.limit, query.offset],
    );
    const total = Number(source.rows[0].document_count ?? 0);
    return {
      source: source.rows[0],
      items: items.rows,
      total,
      next_cursor: query.offset + query.limit < total ? String(query.offset + query.limit) : null,
    };
  }

  async get(tenantId: string, id: string) {
    const result = await this.db.query(
      `SELECT d.*,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS source_name,
              ts.group_id,
              g.name AS group_name,
              g.color AS group_color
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
      [tenantId, id],
    );
    if (!result.rowCount) throw new NotFoundException("文章不存在");
    return result.rows[0];
  }

  async delete(tenantId: string, id: string, actorUserId?: string) {
    return this.db.transaction(async (client) => {
      const visible = await client.query<{
        id: string;
        source_id: string;
        title: string;
        canonical_url: string;
        owner_tenant_id: string | null;
        platform?: string | null;
      }>(
        `SELECT d.id, d.source_id, d.title, d.canonical_url, d.owner_tenant_id, d.platform
         FROM documents d
         LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
         WHERE d.id = $2
           AND (d.owner_tenant_id = $1 OR (d.owner_tenant_id IS NULL AND ts.id IS NOT NULL))
           AND NOT EXISTS (
             SELECT 1 FROM tenant_document_exclusions ex
             WHERE ex.tenant_id = $1 AND ex.document_id = d.id
           )
         FOR UPDATE OF d`,
        [tenantId, id],
      );
      if (!visible.rowCount) throw new NotFoundException("文章不存在");

      const doc = visible.rows[0];
      if (doc.owner_tenant_id === tenantId) {
        // Tenant-owned document: delete physically; record tenant tombstone for MCP web_site sources
        await client.query("DELETE FROM outbox_events WHERE aggregate_id = $1", [id]);
        await client.query("DELETE FROM documents WHERE id = $1 AND owner_tenant_id = $2", [id, tenantId]);
        if (doc.platform === "web_site") {
          await client.query(
            `INSERT INTO tenant_document_tombstones(tenant_id, canonical_url, source_id, deleted_document_id)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (tenant_id, canonical_url) DO UPDATE SET
               source_id = EXCLUDED.source_id,
               deleted_document_id = EXCLUDED.deleted_document_id,
               deleted_at = now()`,
            [tenantId, doc.canonical_url, doc.source_id, id],
          );
        }
        return { deleted: true, id, title: doc.title, mode: "deleted" as const };
      }

      // Shared document (ADR-1): hide for this tenant only without affecting other tenants
      await client.query(
        `INSERT INTO tenant_document_exclusions(tenant_id, document_id, excluded_by_user_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, document_id) DO NOTHING`,
        [tenantId, id, actorUserId ?? null],
      );
      return { deleted: true, id, title: doc.title, mode: "excluded" as const };
    });
  }

  async listEvents(tenantId = DEFAULT_TENANT_ID, limit = 100) {
    const result = await this.db.query(
      `SELECT e.id AS event_id, e.event_type, e.aggregate_id AS document_id, e.payload, e.created_at AS occurred_at
       FROM outbox_events e
       LEFT JOIN documents d ON d.id = e.aggregate_id
       LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
       WHERE (e.payload->>'tenant_id' = $1)
          OR (d.id IS NOT NULL AND (d.owner_tenant_id = $1 OR (d.owner_tenant_id IS NULL AND ts.id IS NOT NULL)))
       ORDER BY e.created_at DESC
       LIMIT $2`,
      [tenantId, Math.min(Math.max(limit, 1), 200)],
    );
    return { items: result.rows };
  }
}
