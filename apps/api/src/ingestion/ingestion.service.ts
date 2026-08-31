import { createHash } from "node:crypto";
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from "@nestjs/common";
import { PoolClient } from "pg";
import { PostgresService } from "../data/postgres.service";
import { createId } from "../common/id";
import { errorMessage } from "../common/errors";
import { canonicalizeUrl } from "../documents/url-normalizer";
import { stripMarkdownImages } from "../documents/content-formats";
import { ArticleSummaryCandidate, ArticleSummaryService } from "../documents/article-summary.service";
import { ContentProvider, ProviderDocument, ProviderError } from "../providers/provider.types";
import { RssProvider } from "../providers/rss.provider";
import { HistorySyncRange } from "./ingestion.dto";

interface SourceBinding {
  source_id: string;
  source_name: string;
  group_id: string | null;
  platform: string;
  poll_interval_sec: number;
  binding_id: string;
  provider: string;
  provider_source_id: string;
  has_documents: boolean;
}

interface HistorySyncOptions {
  range: HistorySyncRange;
  since: Date;
  maxPages: number;
}

export interface IngestionProgress {
  stage: "discovering" | "fetching" | "ingesting" | "summarizing";
  completed: number;
  total: number;
}

type IngestionProgressHandler = (progress: IngestionProgress) => void;

@Injectable()
export class IngestionService implements OnApplicationBootstrap {
  private readonly logger = new Logger(IngestionService.name);
  private readonly syncingSourceIds = new Set<string>();

  constructor(
    private readonly db: PostgresService,
    private readonly articleSummaries: ArticleSummaryService,
    private readonly rss: RssProvider,
  ) {}

  async onApplicationBootstrap() {
    const interrupted = await this.db.query(
      `UPDATE source_provider_bindings
       SET status='degraded', last_error_at=now(),
           last_error='同步因 API 重启而中断，请重新发起同步',
           provider_config=provider_config - 'sync_started_at', updated_at=now()
       WHERE status='syncing' AND provider_config ? 'sync_started_at'
       RETURNING source_id`,
    );
    if (interrupted.rowCount) {
      this.logger.warn(`Recovered ${interrupted.rowCount} interrupted sync task(s)`);
    }
    // Re-run aggregate collectors after a deployment so legacy documents are
    // reassigned from the feed container to their item/author source.
    await this.db.query(
      `UPDATE sources SET next_poll_at=now(), updated_at=now()
       WHERE canonical_key LIKE 'rss_feed:%' AND enabled`,
    );
  }

  async syncSource(sourceId: string, refresh = true, onProgress?: IngestionProgressHandler) {
    return this.runSync(sourceId, refresh, undefined, onProgress);
  }

  async syncHistory(sourceId: string, range: HistorySyncRange) {
    const days = range === "week" ? 7 : 30;
    const maxPages = range === "week" ? 2 : 7;
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    return this.runSync(sourceId, true, { range, since, maxPages });
  }

  private async runSync(
    sourceId: string,
    refresh: boolean,
    history?: HistorySyncOptions,
    onProgress?: IngestionProgressHandler,
  ) {
    if (this.syncingSourceIds.has(sourceId)) {
      throw new ConflictException("该公众号正在采集中，请等待当前任务完成");
    }
    this.syncingSourceIds.add(sourceId);
    try {
      const binding = await this.getBinding(sourceId);
      const provider = this.providerFor(binding.provider);
      await this.db.query(
        `UPDATE source_provider_bindings SET status='syncing', last_error=NULL,
           provider_config=jsonb_set(provider_config, '{sync_started_at}', to_jsonb(now()), true),
           updated_at=now() WHERE id=$1`,
        [binding.binding_id],
      );
      onProgress?.({ stage: "discovering", completed: 0, total: 0 });

      const fetched = history
        ? await provider.listHistory(
            binding.provider_source_id,
            history.since,
            history.maxPages,
          )
        : await provider.listLatest(binding.provider_source_id, 50, {
            refresh,
            requireContent: !binding.has_documents,
            onProgress: ({ completed, total }) => {
              onProgress?.({ stage: "fetching", completed, total });
            },
          });
      const items = fetched.documents;
      onProgress?.({ stage: "ingesting", completed: 0, total: items.length });
      const stats = await this.db.transaction(async (client) => {
        let created = 0;
        let updated = 0;
        let duplicated = 0;
        let ignored = 0;
        const summaryCandidates: ArticleSummaryCandidate[] = [];
        let latestPublishedAt: Date | undefined;
        for (const [index, item] of items.entries()) {
          const ingested = await this.ingestOne(client, binding, item);
          const outcome = ingested.outcome;
          if (outcome === "created") created += 1;
          else if (outcome === "updated") updated += 1;
          else if (outcome === "duplicated") duplicated += 1;
          else ignored += 1;
          if ("summaryCandidate" in ingested && ingested.summaryCandidate) {
            summaryCandidates.push(ingested.summaryCandidate);
          }
          if (item.publishedAt && (!latestPublishedAt || item.publishedAt > latestPublishedAt)) {
            latestPublishedAt = item.publishedAt;
          }
          onProgress?.({ stage: "ingesting", completed: index + 1, total: items.length });
        }
        await client.query(
          `INSERT INTO ingestion_cursors(
             binding_id, cursor_type, last_seen_published_at, last_successful_poll_at,
             consecutive_failures, updated_at
           ) VALUES($1,'published_at',$2,now(),0,now())
           ON CONFLICT(binding_id) DO UPDATE SET
             last_seen_published_at=GREATEST(ingestion_cursors.last_seen_published_at, EXCLUDED.last_seen_published_at),
             last_successful_poll_at=now(), consecutive_failures=0, updated_at=now()`,
          [binding.binding_id, latestPublishedAt ?? null],
        );
        const providerStatus = fetched.refreshStatus === "rate_limited" ? "rate_limited" : "active";
        await client.query(
          `UPDATE source_provider_bindings SET status=$2, last_success_at=now(),
             last_error_at=CASE WHEN $2::varchar='rate_limited'::varchar THEN now() ELSE last_error_at END,
             last_error=$3, provider_config=provider_config - 'sync_started_at',
             updated_at=now() WHERE id=$1`,
          [binding.binding_id, providerStatus, fetched.message ?? null],
        );
        const jitter = Math.floor(Math.random() * Math.min(300, binding.poll_interval_sec * 0.1));
        const nextPollSeconds = fetched.refreshStatus === "rate_limited"
          ? 7200
          : binding.poll_interval_sec + jitter;
        await client.query(
          `UPDATE sources SET next_poll_at=now() + ($2 * interval '1 second'),
             last_document_at=COALESCE(GREATEST(last_document_at, $3::timestamptz), last_document_at, $3::timestamptz),
             updated_at=now() WHERE id=$1`,
          [sourceId, nextPollSeconds, latestPublishedAt ?? null],
        );
        return { discovered: items.length, created, updated, duplicated, ignored, summaryCandidates };
      });
      onProgress?.({ stage: "summarizing", completed: 0, total: stats.summaryCandidates.length });
      const summaryStats = await this.articleSummaries.generateAndStoreMany(
        stats.summaryCandidates,
        3,
        (_summaryStats, completed, total) => {
          onProgress?.({ stage: "summarizing", completed, total });
        },
      );
      return {
        sourceId,
        status: fetched.refreshStatus === "rate_limited" ? "rate_limited" : "success",
        message: fetched.message,
        ...(history ? { range: history.range, since: history.since.toISOString() } : {}),
        discovered: stats.discovered,
        created: stats.created,
        updated: stats.updated,
        duplicated: stats.duplicated,
        ignored: stats.ignored,
        summarized: summaryStats.ready,
        summary_failed: summaryStats.failed,
      };
    } catch (error) {
      if (error instanceof ConflictException || error instanceof NotFoundException) throw error;
      const kind = error instanceof ProviderError ? error.kind : "transient";
      const status = kind === "auth_required" ? "auth_required" : kind === "rate_limited" ? "rate_limited" : "degraded";
      const message = errorMessage(error).slice(0, 1000);
      const binding = await this.getBinding(sourceId);
      await this.db.transaction(async (client) => {
        await client.query(
          `UPDATE source_provider_bindings SET status=$2, last_error_at=now(), last_error=$3,
             provider_config=provider_config - 'sync_started_at', updated_at=now() WHERE id=$1`,
          [binding.binding_id, status, message],
        );
        await client.query(
          `INSERT INTO ingestion_cursors(binding_id, last_error_at, consecutive_failures, updated_at)
           VALUES($1,now(),1,now()) ON CONFLICT(binding_id) DO UPDATE SET
             last_error_at=now(), consecutive_failures=ingestion_cursors.consecutive_failures+1, updated_at=now()`,
          [binding.binding_id],
        );
        const backoffSeconds = kind === "auth_required" ? 21600 : kind === "rate_limited" ? 7200 : 900;
        await client.query(
          `UPDATE sources SET next_poll_at=now() + ($2 * interval '1 second'), updated_at=now() WHERE id=$1`,
          [sourceId, backoffSeconds],
        );
      });
      throw error;
    } finally {
      this.syncingSourceIds.delete(sourceId);
    }
  }

  private async getBinding(sourceId: string): Promise<SourceBinding> {
    const result = await this.db.query<SourceBinding>(
      `SELECT s.id AS source_id, s.name AS source_name, s.group_id, s.platform, s.poll_interval_sec,
              b.id AS binding_id, b.provider, b.provider_source_id,
              EXISTS(SELECT 1 FROM documents d WHERE d.source_id=s.id) AS has_documents
       FROM sources s JOIN source_provider_bindings b ON b.source_id=s.id
       WHERE s.id=$1 AND b.enabled ORDER BY b.priority LIMIT 1`,
      [sourceId],
    );
    if (!result.rowCount) throw new NotFoundException("公众号或可用 ProviderBinding 不存在");
    this.providerFor(result.rows[0].provider);
    return result.rows[0];
  }

  private providerFor(name: string): ContentProvider {
    if (name === "rss") return this.rss;
    throw new NotFoundException(`Provider ${name} 尚未实现`);
  }

  private async ingestOne(client: PoolClient, binding: SourceBinding, item: ProviderDocument) {
    const canonicalUrl = canonicalizeUrl(item.url);
    const title = item.title.replace(/\s+/g, " ").trim();
    const contentHtml = item.contentHtml?.trim() || "";
    const contentMarkdown = stripMarkdownImages(item.contentMarkdown?.trim() || "");
    const contentHash = `sha256:${createHash("sha256")
      .update(`${title}\n${contentHtml}\n${contentMarkdown}`).digest("hex")}`;
    const targetSourceId = await this.resolveDocumentSource(client, binding, item);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [canonicalUrl]);
    const tombstone = await client.query(
      "SELECT 1 FROM document_tombstones WHERE canonical_url=$1",
      [canonicalUrl],
    );
    if (tombstone.rowCount) return { outcome: "ignored" as const };
    const existing = await client.query<{
      id: string;
      content_hash: string | null;
      content_version: number;
      summary_status: string;
      summary_content_version: number | null;
    }>(
      `SELECT id, content_hash, content_version, summary_status, summary_content_version
       FROM documents WHERE canonical_url=$1 FOR UPDATE`,
      [canonicalUrl],
    );
    let documentId: string;
    let outcome: "created" | "updated" | "duplicated";
    let contentVersion: number;
    if (!existing.rowCount) {
      documentId = createId("doc");
      contentVersion = 1;
      await client.query(
        `INSERT INTO documents(
           id, source_id, document_type, platform, title, author, canonical_url,
           published_at, content_html, content_markdown, content_hash, content_version,
           language, status, metadata
         ) VALUES($1,$2,'article',$3,$4,$5,$6,$7,$8,$9,$10,1,'zh-CN',$11,$12::jsonb)`,
        [
          documentId,
          targetSourceId,
          binding.platform,
          title,
          item.author || binding.source_name,
          canonicalUrl,
          item.publishedAt ?? null,
          contentHtml,
          contentMarkdown,
          contentHash,
          contentHtml || contentMarkdown ? "ready" : "partial",
          JSON.stringify({ original_author: item.author ?? null }),
        ],
      );
      outcome = "created";
    } else {
      documentId = existing.rows[0].id;
      contentVersion = existing.rows[0].content_version;
      if (existing.rows[0].content_hash !== contentHash) {
        contentVersion += 1;
        await client.query(
          `UPDATE documents SET source_id=$2, title=$3, author=$4, published_at=COALESCE($5,published_at),
             content_html=$6, content_markdown=$7, content_hash=$8, content_version=$9,
             status=$10, summary=NULL, summary_status='pending', summary_model=NULL,
             summary_generated_at=NULL, summary_content_version=NULL, summary_error=NULL,
             ingested_at=now(), updated_at=now() WHERE id=$1`,
          [documentId, targetSourceId, title, item.author || item.sourceName || binding.source_name, item.publishedAt ?? null,
            contentHtml, contentMarkdown, contentHash, contentVersion,
            contentHtml || contentMarkdown ? "ready" : "partial"],
        );
        outcome = "updated";
      } else {
        await client.query(
          "UPDATE documents SET source_id=$2, updated_at=now() WHERE id=$1 AND source_id<>$2",
          [documentId, targetSourceId],
        );
        outcome = "duplicated";
      }
    }

    const rawJson = JSON.stringify(item.raw);
    const rawHash = `sha256:${createHash("sha256").update(rawJson).digest("hex")}`;
    await client.query(
      `INSERT INTO provider_receipts(
         id, document_id, binding_id, provider, provider_item_id, raw_payload_hash, raw_payload_json
       ) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)
       ON CONFLICT(binding_id, provider_item_id) DO UPDATE SET
         document_id=EXCLUDED.document_id, fetched_at=now(),
         raw_payload_hash=EXCLUDED.raw_payload_hash, raw_payload_json=EXCLUDED.raw_payload_json`,
      [createId("rcpt"), documentId, binding.binding_id, binding.provider,
        item.providerItemId || canonicalUrl, rawHash, rawJson],
    );

    if (outcome !== "duplicated") {
      const eventId = createId("evt");
      const eventType = outcome === "created" ? "document.created" : "document.updated";
      await client.query(
        `INSERT INTO outbox_events(id,event_type,aggregate_id,payload)
         VALUES($1,$2,$3,$4::jsonb)`,
        [eventId, eventType, documentId, JSON.stringify({
          event_id: eventId,
          event_type: eventType,
          document_id: documentId,
          source_id: targetSourceId,
          content_version: contentVersion,
          occurred_at: new Date().toISOString(),
        })],
      );
    }
    const needsSummary = Boolean(contentMarkdown) && (
      outcome !== "duplicated"
      || existing.rows[0]?.summary_status !== "ready"
      || existing.rows[0]?.summary_content_version !== contentVersion
    );
    return {
      outcome,
      ...(needsSummary ? {
        summaryCandidate: {
          documentId,
          contentVersion,
          title,
          contentMarkdown,
        },
      } : {}),
    };
  }

  private async resolveDocumentSource(
    client: PoolClient,
    binding: SourceBinding,
    item: ProviderDocument,
  ): Promise<string> {
    const sourceIdentifier = item.sourceIdentifier?.trim();
    if (!sourceIdentifier) return binding.source_id;
    const canonicalKey = `wechat_mp:${sourceIdentifier}`;
    const sourceName = item.sourceName?.trim() || item.author?.trim() || sourceIdentifier;
    const sourceId = createId("src");
    const result = await client.query<{ id: string }>(
      `INSERT INTO sources(
         id, group_id, platform, name, canonical_key, enabled, priority, poll_interval_sec, next_poll_at
       ) VALUES($1,$2,'wechat_mp',$3,$4,true,100,$5,now())
       ON CONFLICT (canonical_key) WHERE canonical_key IS NOT NULL DO UPDATE SET
         name=EXCLUDED.name,
         group_id=COALESCE(sources.group_id, EXCLUDED.group_id), updated_at=now()
       RETURNING id`,
      [sourceId, binding.group_id, sourceName, canonicalKey, binding.poll_interval_sec],
    );
    return result.rows[0].id;
  }
}
