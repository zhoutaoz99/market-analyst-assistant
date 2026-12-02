import { Injectable, Logger } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { createId } from "../common/id";
import { PostgresService } from "../data/postgres.service";

export interface McpCallLogEntry {
  tokenId: string | null;
  tenantId: string;
  toolName: string;
  sourceId?: string | null;
  status: "success" | "error" | "denied" | "rate_limited";
  errorCode?: string | null;
  durationMs: number;
  requestId?: string | null;
  detail?: Record<string, unknown>;
}

const RETENTION_DAYS = 30;
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class McpAuditService {
  private readonly logger = new Logger(McpAuditService.name);

  constructor(private readonly db: PostgresService) {}

  recordAsync(entry: McpCallLogEntry): void {
    void this.record(entry);
  }

  async record(entry: McpCallLogEntry): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO mcp_call_logs(
           id, token_id, tenant_id, tool_name, source_id, status,
           error_code, duration_ms, request_id, detail
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
        [
          createId("mcl"),
          entry.tokenId,
          entry.tenantId,
          entry.toolName,
          entry.sourceId ?? null,
          entry.status,
          entry.errorCode ?? null,
          Math.max(0, Math.round(entry.durationMs)),
          entry.requestId ?? null,
          JSON.stringify(entry.detail ?? {}),
        ],
      );
    } catch (error) {
      this.logger.warn(`Failed to write mcp_call_logs (${entry.toolName}): ${String(error)}`);
    }
  }

  @Interval(CLEANUP_INTERVAL_MS)
  async cleanupExpiredLogs(): Promise<number> {
    if (process.env.SCHEDULER_ENABLED === "false") return 0;
    try {
      const result = await this.db.query(
        `DELETE FROM mcp_call_logs WHERE created_at < now() - ($1 * interval '1 day')`,
        [RETENTION_DAYS],
      );
      const deleted = result.rowCount ?? 0;
      if (deleted > 0) {
        this.logger.log(`Cleaned up ${deleted} expired mcp_call_logs row(s) older than ${RETENTION_DAYS} days`);
      }
      return deleted;
    } catch (error) {
      this.logger.warn(`Failed to cleanup mcp_call_logs: ${String(error)}`);
      return 0;
    }
  }
}
