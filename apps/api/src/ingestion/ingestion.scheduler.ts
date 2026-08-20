import { ConflictException, Injectable, Logger } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { PostgresService } from "../data/postgres.service";
import { IngestionService } from "./ingestion.service";

@Injectable()
export class IngestionScheduler {
  private readonly logger = new Logger(IngestionScheduler.name);
  private running = false;

  constructor(
    private readonly db: PostgresService,
    private readonly ingestion: IngestionService,
  ) {}

  @Interval(Number(process.env.SCHEDULER_TICK_MS ?? 60000))
  async tick() {
    if (
      process.env.SCHEDULER_ENABLED === "false"
      || this.running
      || this.ingestion.isProviderRefreshRunning()
    ) return;
    this.running = true;
    try {
      const due = await this.db.query<{ id: string }>(
        `SELECT s.id FROM sources s
         WHERE s.enabled AND s.next_poll_at<=now()
           AND EXISTS(
             SELECT 1 FROM source_provider_bindings b
             WHERE b.source_id=s.id AND b.enabled
           )
         ORDER BY s.priority, s.next_poll_at LIMIT 1`,
      );
      if (due.rowCount) await this.ingestion.syncSource(due.rows[0].id, true);
    } catch (error) {
      if (error instanceof ConflictException) return;
      this.logger.warn(`Scheduled ingestion failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
