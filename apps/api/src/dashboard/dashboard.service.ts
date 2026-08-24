import { Injectable } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";

@Injectable()
export class DashboardService {
  constructor(private readonly db: PostgresService) {}

  async get() {
    const [summary, recent, alerts, activity] = await Promise.all([
      this.db.query(`
        SELECT
          (SELECT count(*)::int FROM source_groups) AS group_count,
          (SELECT count(*)::int FROM sources
           WHERE enabled AND COALESCE(canonical_key, '') NOT LIKE 'rss_feed:%') AS source_count,
          (SELECT count(*)::int FROM documents) AS document_count,
          (SELECT count(*)::int FROM documents WHERE first_seen_at >= now() - interval '24 hours') AS new_24h,
          (SELECT count(*)::int FROM source_provider_bindings WHERE status <> 'active') AS provider_alerts
      `),
      this.db.query(`
        SELECT d.id,d.title,d.published_at,d.first_seen_at,s.name AS source_name,g.name AS group_name,g.color AS group_color
        FROM documents d JOIN sources s ON s.id=d.source_id LEFT JOIN source_groups g ON g.id=s.group_id
        ORDER BY d.first_seen_at DESC LIMIT 8
      `),
      this.db.query(`
        SELECT s.id,s.name,b.status,b.last_error,b.last_error_at,b.last_success_at
        FROM source_provider_bindings b JOIN sources s ON s.id=b.source_id
        WHERE b.status <> 'active' ORDER BY b.last_error_at DESC LIMIT 8
      `),
      this.db.query(`
        SELECT to_char(date_trunc('day', first_seen_at), 'YYYY-MM-DD') AS day, count(*)::int AS count
        FROM documents WHERE first_seen_at >= now() - interval '7 days'
        GROUP BY 1 ORDER BY 1
      `),
    ]);
    return {
      summary: summary.rows[0],
      recentDocuments: recent.rows,
      alerts: alerts.rows,
      sevenDayActivity: activity.rows,
    };
  }
}
