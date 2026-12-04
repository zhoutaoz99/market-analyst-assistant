import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  Optional,
} from "@nestjs/common";
import { PoolClient } from "pg";
import { PostgresService } from "../data/postgres.service";
import { errorMessage } from "../common/errors";
import { ArticleSummaryCandidate, ArticleSummaryService } from "../documents/article-summary.service";
import { DocumentIngestWriter } from "../documents/document-ingest-writer";
import { Mp2RssProvider } from "../providers/mp2rss.provider";
import { ContentProvider, ProviderDocument, ProviderError } from "../providers/provider.types";
import { SettingsService } from "../settings/settings.service";

interface SourceBinding {
  source_id: string;
  source_name: string;
  group_id: string | null;
  platform: string;
  binding_id: string;
  provider: string;
  provider_source_id: string;
  has_documents: boolean;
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
    private readonly mp2rss: Mp2RssProvider,
    private readonly settings: SettingsService,
    @Optional() private readonly ingestWriter: DocumentIngestWriter = new DocumentIngestWriter(),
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
  }

  async assertTenantHasSource(tenantId: string, sourceId: string) {
    const res = await this.db.query<{ id: string }>(
      "SELECT id FROM tenant_sources WHERE tenant_id = $1 AND source_id = $2",
      [tenantId, sourceId],
    );
    if (!res.rowCount) {
      throw new NotFoundException("公众号不存在");
    }
  }

  async syncSource(sourceId: string, refresh = true, onProgress?: IngestionProgressHandler) {
    if (this.syncingSourceIds.has(sourceId)) {
      throw new ConflictException("该公众号正在采集中，请等待当前任务完成");
    }
    this.syncingSourceIds.add(sourceId);
    try {
      const binding = await this.getBinding(sourceId);
      if (binding.provider === "mcp") {
        await this.db.query(
          `UPDATE sources
           SET next_poll_at = now(),
               sync_lease_owner = CASE WHEN sync_lease_until IS NOT NULL AND sync_lease_until < now() THEN NULL ELSE sync_lease_owner END,
               sync_lease_started_at = CASE WHEN sync_lease_until IS NOT NULL AND sync_lease_until < now() THEN NULL ELSE sync_lease_started_at END,
               sync_lease_until = CASE WHEN sync_lease_until IS NOT NULL AND sync_lease_until < now() THEN NULL ELSE sync_lease_until END,
               sync_lease_created = CASE WHEN sync_lease_until IS NOT NULL AND sync_lease_until < now() THEN 0 ELSE sync_lease_created END,
               updated_at = now()
           WHERE id = $1`,
          [sourceId],
        );
        return {
          sourceId,
          status: "queued_for_mcp" as const,
          message: "已标记为待采集，将在数字员工下次轮询时优先处理",
          discovered: 0,
          created: 0,
          updated: 0,
          duplicated: 0,
          ignored: 0,
          summarized: 0,
          summary_failed: 0,
        };
      }
      const provider = this.providerFor(binding.provider);
      await this.db.query(
        `UPDATE source_provider_bindings SET status='syncing', last_error=NULL,
           provider_config=jsonb_set(provider_config, '{sync_started_at}', to_jsonb(now()), true),
           updated_at=now() WHERE id=$1`,
        [binding.binding_id],
      );
      onProgress?.({ stage: "discovering", completed: 0, total: 0 });

      const fetched = await provider.listLatest(binding.provider_source_id, 50, {
        refresh,
        requireContent: !binding.has_documents,
        onProgress: ({ completed, total }) => {
          onProgress?.({ stage: "fetching", completed, total });
        },
      });
      const items = fetched.documents;
      const { pollIntervalSec } = await this.settings.get("mp2rss");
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
          `UPDATE source_provider_bindings SET status=$2, last_success_at=now(), last_sync_created=$4,
             last_error_at=CASE WHEN $2::varchar='rate_limited'::varchar THEN now() ELSE last_error_at END,
             last_error=$3, provider_config=provider_config - 'sync_started_at',
             updated_at=now() WHERE id=$1`,
          [binding.binding_id, providerStatus, fetched.message ?? null, created],
        );
        const jitter = Math.floor(Math.random() * Math.min(300, pollIntervalSec * 0.1));
        const nextPollSeconds = fetched.refreshStatus === "rate_limited"
          ? 7200
          : pollIntervalSec + jitter;
        await client.query(
          `UPDATE sources SET poll_interval_sec=$4, next_poll_at=now() + ($2 * interval '1 second'),
             last_document_at=COALESCE(GREATEST(last_document_at, $3::timestamptz), last_document_at, $3::timestamptz),
             updated_at=now() WHERE id=$1`,
          [sourceId, nextPollSeconds, latestPublishedAt ?? null, pollIntervalSec],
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
        const cursorRes = await client.query<{ consecutive_failures: number }>(
          `INSERT INTO ingestion_cursors(binding_id, last_error_at, consecutive_failures, updated_at)
           VALUES($1,now(),1,now()) ON CONFLICT(binding_id) DO UPDATE SET
             last_error_at=now(), consecutive_failures=ingestion_cursors.consecutive_failures+1, updated_at=now()
           RETURNING consecutive_failures`,
          [binding.binding_id],
        );
        const consecutiveFailures = Number(cursorRes.rows[0]?.consecutive_failures ?? 1);
        const backoffSeconds = computeBackoffSeconds(error, consecutiveFailures);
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
      `SELECT s.id AS source_id, s.name AS source_name, s.group_id, s.platform,
              b.id AS binding_id, b.provider, b.provider_source_id,
              EXISTS(SELECT 1 FROM documents d WHERE d.source_id=s.id) AS has_documents
       FROM sources s JOIN source_provider_bindings b ON b.source_id=s.id
       WHERE s.id=$1 AND b.enabled ORDER BY b.priority LIMIT 1`,
      [sourceId],
    );
    if (!result.rowCount) throw new NotFoundException("公众号或可用 ProviderBinding 不存在");
    if (result.rows[0].provider !== "mcp") {
      this.providerFor(result.rows[0].provider);
    }
    return result.rows[0];
  }

  private providerFor(name: string): ContentProvider {
    if (name === "mp2rss") return this.mp2rss;
    throw new NotFoundException(`Provider ${name} 尚未实现`);
  }

  private ingestOne(client: PoolClient, binding: SourceBinding, item: ProviderDocument) {
    return this.ingestWriter.ingestOne(client, binding, item, { ownerTenantId: null });
  }
}

export function computeBackoffSeconds(error: unknown, consecutiveFailures = 1) {
  if (error instanceof ProviderError) {
    if (error.kind === "rate_limited") {
      if (typeof error.retryAfterSec === "number" && Number.isFinite(error.retryAfterSec) && error.retryAfterSec > 0) {
        return Math.max(60, Math.min(7200, Math.trunc(error.retryAfterSec)));
      }
      return 7200;
    }
    if (error.kind === "auth_required") return 21600;
    if (error.status === 404) return 21600;
  }
  const failures = Number.isFinite(consecutiveFailures) ? Math.max(1, Math.trunc(consecutiveFailures)) : 1;
  if (failures <= 1) return 180;
  if (failures === 2) return 600;
  return 900;
}
