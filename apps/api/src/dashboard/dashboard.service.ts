import { Injectable } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";

@Injectable()
export class DashboardService {
  constructor(private readonly db: PostgresService) {}

  async get() {
    const [summary, recent, alerts, activity, groupActivity, activityByGroup] = await Promise.all([
      this.db.query(`
        SELECT
          (SELECT count(*)::int FROM source_groups) AS group_count,
          (SELECT count(*)::int FROM sources WHERE enabled) AS source_count,
          (SELECT count(*)::int FROM sources) AS total_source_count,
          (SELECT count(*)::int FROM sources s
            JOIN source_provider_bindings b ON b.source_id = s.id AND b.provider = 'mp2rss'
            WHERE s.enabled) AS mp2rss_enabled_count,
          (SELECT count(*)::int FROM documents) AS document_count,
          (SELECT count(*)::int FROM documents WHERE first_seen_at >= now() - interval '24 hours') AS new_24h,
          (SELECT count(*)::int FROM documents WHERE summary_status = 'ready') AS summary_ready_count,
          (SELECT count(*)::int FROM source_provider_bindings WHERE status <> 'active') AS provider_alerts,
          (SELECT count(*)::int FROM report_schedules WHERE enabled) AS active_schedule_count
      `),
      this.db.query(`
        SELECT d.id, d.source_id, d.title, d.published_at, d.first_seen_at,
               d.summary, d.summary_status, d.summary_model,
               s.name AS source_name, s.group_id, g.name AS group_name, g.color AS group_color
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
      this.db.query(`
        SELECT g.id, g.name, g.color, count(d.id)::int AS count
        FROM source_groups g
        LEFT JOIN sources s ON s.group_id = g.id
        LEFT JOIN documents d ON d.source_id = s.id AND d.first_seen_at >= now() - interval '7 days'
        GROUP BY g.id, g.name, g.color
        ORDER BY count(d.id) DESC, g.name ASC
      `),
      this.db.query(`
        SELECT to_char(date_trunc('day', d.first_seen_at), 'YYYY-MM-DD') AS day,
               s.group_id,
               count(*)::int AS count
        FROM documents d
        JOIN sources s ON s.id = d.source_id
        WHERE d.first_seen_at >= now() - interval '7 days' AND s.group_id IS NOT NULL
        GROUP BY 1, 2
        ORDER BY 1
      `),
    ]);
    return {
      summary: summary.rows[0],
      recentDocuments: recent.rows,
      alerts: alerts.rows,
      sevenDayActivity: activity.rows,
      groupActivity: groupActivity.rows,
      sevenDayByGroup: activityByGroup.rows,
    };
  }
}
