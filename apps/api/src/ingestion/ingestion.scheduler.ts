import { ConflictException, Injectable, Logger } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { errorMessage } from "../common/errors";
import { PostgresService } from "../data/postgres.service";
import { Mp2RssProvider, Mp2RssSubscription } from "../providers/mp2rss.provider";
import { ProviderError } from "../providers/provider.types";
import { SettingsService } from "../settings/settings.service";
import { computeBackoffSeconds, IngestionService } from "./ingestion.service";

const MAX_DUE_SCAN_PER_TICK = 50;
const MAX_ARTICLE_SYNCS_PER_TICK = 5;

interface DueMp2RssSource {
  id: string;
  name: string;
  binding_id: string;
  provider_source_id: string;
  last_success_at: Date | string | null;
  provider_config: Record<string, unknown> | null;
}

@Injectable()
export class IngestionScheduler {
  private readonly logger = new Logger(IngestionScheduler.name);
  private running = false;

  constructor(
    private readonly db: PostgresService,
    private readonly ingestion: IngestionService,
    private readonly mp2rss: Mp2RssProvider,
    private readonly settings: SettingsService,
  ) {}

  @Interval(Number(process.env.SCHEDULER_TICK_MS ?? 60000))
  async tick() {
    if (process.env.SCHEDULER_ENABLED === "false" || this.running) return;
    this.running = true;
    try {
      const due = await this.db.query<DueMp2RssSource>(
        `SELECT s.id, s.name,
                b.id AS binding_id, b.provider_source_id,
                b.last_success_at, b.provider_config
         FROM sources s
         JOIN source_provider_bindings b
           ON b.source_id=s.id AND b.enabled AND b.provider='mp2rss'
         WHERE s.enabled AND s.next_poll_at<=now()
         ORDER BY s.priority, s.next_poll_at
         LIMIT $1`,
        [MAX_DUE_SCAN_PER_TICK],
      );
      if (!due.rowCount) return;

      const { pollIntervalSec } = await this.settings.get("mp2rss");

      let remoteByMpId: Map<string, Mp2RssSubscription>;
      try {
        const subscriptions = await this.mp2rss.listSubscriptions();
        remoteByMpId = new Map(subscriptions.map((sub) => [String(sub.mpId), sub]));
      } catch (error) {
        await this.handlePrecheckFailure(due.rows, error);
        return;
      }

      let syncedCount = 0;
      for (const source of due.rows) {
        const remote = remoteByMpId.get(source.provider_source_id);
        if (!remote) {
          await this.markUnsubscribed(source);
          continue;
        }

        const storedLastArticleAtMs = parseStoredTimestampMs(source.provider_config?.mp_last_article_at);
        const hasSyncedBefore = Boolean(source.last_success_at);
        const hasNoNewArticles = hasSyncedBefore && (
          remote.mpLastArticleAtMs === null
          || (storedLastArticleAtMs !== null && remote.mpLastArticleAtMs <= storedLastArticleAtMs)
        );

        if (hasNoNewArticles) {
          await this.advanceUnchangedSource(source, remote, pollIntervalSec);
          continue;
        }

        if (syncedCount >= MAX_ARTICLE_SYNCS_PER_TICK) continue;

        try {
          await this.ingestion.syncSource(source.id, true);
          await this.updateRemoteMetadata(source, remote);
          syncedCount += 1;
        } catch (error) {
          if (error instanceof ConflictException) continue;
          if (error instanceof ProviderError && (error.kind === "auth_required" || error.kind === "rate_limited")) {
            this.logger.warn(`Scheduled ingestion paused on ${error.kind}: ${error.message}`);
            break;
          }
          this.logger.warn(`Scheduled ingestion failed for ${source.name}: ${errorMessage(error)}`);
        }
      }
    } catch (error) {
      if (error instanceof ConflictException) return;
      this.logger.warn(`Scheduled ingestion failed: ${errorMessage(error)}`);
    } finally {
      this.running = false;
    }
  }

  private async advanceUnchangedSource(
    source: DueMp2RssSource,
    remote: Mp2RssSubscription,
    pollIntervalSec: number,
  ) {
    const jitter = Math.floor(Math.random() * Math.min(300, pollIntervalSec * 0.1));
    const nextPollSeconds = pollIntervalSec + jitter;
    const configPatch = JSON.stringify({
      mp_id: remote.mpId,
      mp_name: remote.mpName,
      mp_avatar_url: remote.mpAvatarUrl,
      mp_last_article_at: remote.mpLastArticleAtMs,
    });
    await this.db.transaction(async (client) => {
      await client.query(
        `UPDATE source_provider_bindings
         SET status='active', last_success_at=now(), last_sync_created=0, last_error=NULL,
             provider_config=provider_config || $2::jsonb, updated_at=now()
         WHERE id=$1`,
        [source.binding_id, configPatch],
      );
      await client.query(
        `INSERT INTO ingestion_cursors(binding_id, cursor_type, last_successful_poll_at, consecutive_failures, updated_at)
         VALUES($1,'published_at',now(),0,now())
         ON CONFLICT(binding_id) DO UPDATE SET
           last_successful_poll_at=now(), consecutive_failures=0, updated_at=now()`,
        [source.binding_id],
      );
      await client.query(
        `UPDATE sources
         SET name=$2, poll_interval_sec=$4, next_poll_at=now() + ($3 * interval '1 second'), updated_at=now()
         WHERE id=$1`,
        [source.id, remote.mpName, nextPollSeconds, pollIntervalSec],
      );
    });
  }

  private async updateRemoteMetadata(source: DueMp2RssSource, remote: Mp2RssSubscription) {
    const configPatch = JSON.stringify({
      mp_id: remote.mpId,
      mp_name: remote.mpName,
      mp_avatar_url: remote.mpAvatarUrl,
      mp_last_article_at: remote.mpLastArticleAtMs,
    });
    await this.db.query(
      `UPDATE source_provider_bindings
       SET provider_config=provider_config || $2::jsonb, updated_at=now()
       WHERE id=$1`,
      [source.binding_id, configPatch],
    );
    if (remote.mpName && remote.mpName !== source.name) {
      await this.db.query(
        `UPDATE sources SET name=$2, updated_at=now() WHERE id=$1`,
        [source.id, remote.mpName],
      );
    }
  }

  private async markUnsubscribed(source: DueMp2RssSource) {
    const message = "该公众号在 Mp2RSS 中未订阅或已取消订阅";
    await this.db.transaction(async (client) => {
      await client.query(
        `UPDATE source_provider_bindings
         SET status='degraded', last_error_at=now(), last_error=$2, updated_at=now()
         WHERE id=$1`,
        [source.binding_id, message],
      );
      await client.query(
        `INSERT INTO ingestion_cursors(binding_id, last_error_at, consecutive_failures, updated_at)
         VALUES($1,now(),1,now())
         ON CONFLICT(binding_id) DO UPDATE SET
           last_error_at=now(), consecutive_failures=ingestion_cursors.consecutive_failures+1, updated_at=now()`,
        [source.binding_id],
      );
      await client.query(
        `UPDATE sources SET next_poll_at=now() + ($2 * interval '1 second'), updated_at=now() WHERE id=$1`,
        [source.id, 21600],
      );
    });
  }

  private async handlePrecheckFailure(dueSources: DueMp2RssSource[], error: unknown) {
    const message = errorMessage(error).slice(0, 1000);
    const kind = error instanceof ProviderError ? error.kind : "transient";
    const status = kind === "auth_required" ? "auth_required" : kind === "rate_limited" ? "rate_limited" : "degraded";
    this.logger.warn(`Mp2RSS precheck failed (${status}): ${message}`);

    const sourceIds = dueSources.map((item) => item.id);
    const bindingIds = dueSources.map((item) => item.binding_id);
    await this.db.transaction(async (client) => {
      await client.query(
        `UPDATE source_provider_bindings
         SET status=$2, last_error_at=now(), last_error=$3, updated_at=now()
         WHERE id=ANY($1::varchar[])`,
        [bindingIds, status, message],
      );
      const cursorRes = await client.query<{ consecutive_failures: number }>(
        `INSERT INTO ingestion_cursors(binding_id, last_error_at, consecutive_failures, updated_at)
         SELECT b_id, now(), 1, now()
         FROM unnest($1::varchar[]) AS b_id
         ON CONFLICT(binding_id) DO UPDATE SET
           last_error_at=now(),
           consecutive_failures=ingestion_cursors.consecutive_failures+1,
           updated_at=now()
         RETURNING consecutive_failures`,
        [bindingIds],
      );
      const maxFailures = cursorRes.rows.reduce(
        (max, row) => Math.max(max, Number(row.consecutive_failures ?? 1)),
        1,
      );
      const backoffSeconds = computeBackoffSeconds(error, maxFailures);
      await client.query(
        `UPDATE sources
         SET next_poll_at=now() + ($2 * interval '1 second'), updated_at=now()
         WHERE id=ANY($1::varchar[])`,
        [sourceIds, backoffSeconds],
      );
    });
  }
}

function parseStoredTimestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
