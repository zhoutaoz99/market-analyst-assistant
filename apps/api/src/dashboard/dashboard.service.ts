import { Injectable } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";
import { DEFAULT_TENANT_ID } from "../tenants/tenant.types";

@Injectable()
export class DashboardService {
  constructor(private readonly db: PostgresService) {}

  async get(tenantId = DEFAULT_TENANT_ID) {
    const visibleDocsCte = `
      WITH visible_docs AS (
        SELECT d.id, d.source_id, d.title, d.published_at, d.first_seen_at,
               d.summary, d.summary_status, d.summary_model,
               COALESCE(NULLIF(ts.alias_name, ''), s.name) AS source_name,
               ts.group_id,
               g.name AS group_name,
               g.color AS group_color
        FROM documents d
        JOIN sources s ON s.id = d.source_id
        LEFT JOIN tenant_sources ts ON ts.tenant_id = $1 AND ts.source_id = d.source_id
        LEFT JOIN source_groups g ON g.id = ts.group_id AND g.tenant_id = $1
        WHERE (d.owner_tenant_id = $1 OR (d.owner_tenant_id IS NULL AND ts.id IS NOT NULL))
          AND NOT EXISTS (
            SELECT 1 FROM tenant_document_exclusions ex
            WHERE ex.tenant_id = $1 AND ex.document_id = d.id
          )
      )
    `;

    const [summary, recent, alerts, activity, groupActivity, activityByGroup] = await Promise.all([
      this.db.query(
        `${visibleDocsCte}
         SELECT
           (SELECT count(*)::int FROM source_groups WHERE tenant_id = $1) AS group_count,
           (SELECT count(*)::int FROM tenant_sources WHERE tenant_id = $1 AND enabled) AS source_count,
           (SELECT count(*)::int FROM tenant_sources WHERE tenant_id = $1) AS total_source_count,
           (SELECT count(*)::int FROM tenant_sources ts
             JOIN source_provider_bindings b ON b.source_id = ts.source_id AND b.provider = 'mp2rss'
             WHERE ts.tenant_id = $1 AND ts.enabled) AS mp2rss_enabled_count,
           (SELECT count(*)::int FROM tenant_sources ts
             JOIN source_provider_bindings b ON b.source_id = ts.source_id AND b.provider = 'mcp'
             WHERE ts.tenant_id = $1 AND ts.enabled) AS mcp_enabled_count,
           (SELECT count(*)::int FROM visible_docs) AS document_count,
           (SELECT count(*)::int FROM visible_docs WHERE first_seen_at >= now() - interval '24 hours') AS new_24h,
           (SELECT count(*)::int FROM visible_docs WHERE summary_status = 'ready') AS summary_ready_count,
           (SELECT count(*)::int FROM tenant_sources ts
             JOIN source_provider_bindings b ON b.source_id = ts.source_id
             WHERE ts.tenant_id = $1 AND b.status <> 'active') AS provider_alerts,
           (SELECT count(*)::int FROM report_schedules WHERE tenant_id = $1 AND enabled) AS active_schedule_count`,
        [tenantId],
      ),
      this.db.query(
        `${visibleDocsCte}
         SELECT id, source_id, title, published_at, first_seen_at,
                summary, summary_status, summary_model,
                source_name, group_id, group_name, group_color
         FROM visible_docs
         ORDER BY first_seen_at DESC LIMIT 8`,
        [tenantId],
      ),
      this.db.query(
        `SELECT s.id,
                COALESCE(NULLIF(ts.alias_name, ''), s.name) AS name,
                b.status, b.last_error, b.last_error_at, b.last_success_at
         FROM tenant_sources ts
         JOIN sources s ON s.id = ts.source_id
         JOIN source_provider_bindings b ON b.source_id = s.id
         WHERE ts.tenant_id = $1 AND b.status <> 'active'
         ORDER BY b.last_error_at DESC LIMIT 8`,
        [tenantId],
      ),
      this.db.query(
        `${visibleDocsCte}
         SELECT to_char(date_trunc('day', first_seen_at), 'YYYY-MM-DD') AS day, count(*)::int AS count
         FROM visible_docs
         WHERE first_seen_at >= now() - interval '7 days'
         GROUP BY 1 ORDER BY 1`,
        [tenantId],
      ),
      this.db.query(
        `${visibleDocsCte}
         SELECT g.id, g.name, g.color, count(vd.id)::int AS count
         FROM source_groups g
         LEFT JOIN visible_docs vd ON vd.group_id = g.id AND vd.first_seen_at >= now() - interval '7 days'
         WHERE g.tenant_id = $1
         GROUP BY g.id, g.name, g.color
         ORDER BY count(vd.id) DESC, g.name ASC`,
        [tenantId],
      ),
      this.db.query(
        `${visibleDocsCte}
         SELECT to_char(date_trunc('day', first_seen_at), 'YYYY-MM-DD') AS day,
                group_id,
                count(*)::int AS count
         FROM visible_docs
         WHERE first_seen_at >= now() - interval '7 days' AND group_id IS NOT NULL
         GROUP BY 1, 2
         ORDER BY 1`,
        [tenantId],
      ),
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
