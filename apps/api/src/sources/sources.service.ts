import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PoolClient } from "pg";
import { PostgresService } from "../data/postgres.service";
import { createId } from "../common/id";
import { Mp2RssProvider, Mp2RssSubscription } from "../providers/mp2rss.provider";
import {
  CreateGroupDto,
  CreateMp2RssSourceDto,
  SyncMp2RssSubscriptionsDto,
  UpdateGroupDto,
  UpdateSourceDto,
} from "./sources.dto";

export const DEFAULT_MP2RSS_POLL_INTERVAL_SEC = 1800;

@Injectable()
export class SourcesService {
  constructor(
    private readonly db: PostgresService,
    private readonly mp2rss: Mp2RssProvider,
  ) {}

  async listGroups() {
    const result = await this.db.query(
      `SELECT g.*, count(s.id)::int AS source_count,
              count(s.id) FILTER (WHERE s.enabled)::int AS enabled_source_count
       FROM source_groups g LEFT JOIN sources s
         ON s.group_id = g.id
       GROUP BY g.id ORDER BY g.created_at`,
    );
    return result.rows;
  }

  async createGroup(dto: CreateGroupDto) {
    try {
      const result = await this.db.query(
        `INSERT INTO source_groups(id, name, description, color)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [createId("grp"), dto.name.trim(), dto.description?.trim() ?? "", dto.color ?? "#16a085"],
      );
      return result.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new ConflictException("分组名称已存在");
      throw error;
    }
  }

  async updateGroup(id: string, dto: UpdateGroupDto) {
    const result = await this.db.query(
      `UPDATE source_groups SET name=$2, description=$3, color=$4, updated_at=now()
       WHERE id=$1 RETURNING *`,
      [id, dto.name.trim(), dto.description?.trim() ?? "", dto.color ?? "#16a085"],
    );
    if (!result.rowCount) throw new NotFoundException("分组不存在");
    return result.rows[0];
  }

  async deleteGroup(id: string) {
    const result = await this.db.query("DELETE FROM source_groups WHERE id=$1 RETURNING id", [id]);
    if (!result.rowCount) throw new NotFoundException("分组不存在");
    return { deleted: true };
  }

  async listSources(groupId?: string) {
    const result = await this.db.query(
      `SELECT s.*, g.name AS group_name, g.color AS group_color,
              b.id AS binding_id, b.provider, b.provider_source_id,
              b.provider_config->>'mp_avatar_url' AS avatar_url,
              COALESCE(b.status, 'manual') AS provider_status,
              b.last_success_at, b.last_error_at, b.last_error,
              (SELECT count(*)::int FROM documents d WHERE d.source_id=s.id) AS document_count
       FROM sources s
       LEFT JOIN source_groups g ON g.id=s.group_id
       LEFT JOIN LATERAL (
         SELECT * FROM source_provider_bindings b0 WHERE b0.source_id=s.id AND b0.enabled
         ORDER BY b0.priority LIMIT 1
       ) b ON true
       WHERE ($1::text IS NULL OR s.group_id=$1)
       ORDER BY s.enabled DESC, s.priority, s.name`,
      [groupId ?? null],
    );
    return result.rows;
  }

  async createMp2RssSource(dto: CreateMp2RssSourceDto) {
    const subscription = await this.mp2rss.subscribeByArticleUrl(dto.articleUrl);
    try {
      return await this.db.transaction(async (client) => {
        const upserted = await this.upsertMp2RssSubscription(client, subscription, {
          groupId: dto.groupId || null,
          pollIntervalSec: dto.pollIntervalSec ?? DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
          priority: dto.priority ?? 100,
          conflictIfBound: true,
        });
        return {
          ...upserted.source,
          binding_id: upserted.bindingId,
          provider: "mp2rss",
          provider_source_id: String(subscription.mpId),
          provider_status: "active",
          avatar_url: subscription.mpAvatarUrl,
          action: upserted.action,
        };
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new ConflictException("该公众号已订阅");
      }
      throw error;
    }
  }

  async syncMp2RssSubscriptions(dto: SyncMp2RssSubscriptionsDto = {}) {
    const subscriptions = await this.mp2rss.listSubscriptions();
    return this.db.transaction(async (client) => {
      let created = 0;
      let linked = 0;
      let updated = 0;
      for (const subscription of subscriptions) {
        const result = await this.upsertMp2RssSubscription(client, subscription, {
          groupId: dto.groupId || null,
          pollIntervalSec: dto.pollIntervalSec ?? DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
          priority: 100,
          conflictIfBound: false,
        });
        if (result.action === "created") created += 1;
        else if (result.action === "linked") linked += 1;
        else updated += 1;
      }
      return {
        total: subscriptions.length,
        created,
        linked,
        updated,
      };
    });
  }

  async updateSource(id: string, dto: UpdateSourceDto) {
    const current = await this.db.query("SELECT * FROM sources WHERE id=$1", [id]);
    if (!current.rowCount) throw new NotFoundException("公众号不存在");
    const source = current.rows[0] as Record<string, unknown>;
    const result = await this.db.query(
      `UPDATE sources SET group_id=$2, name=$3, enabled=$4, priority=$5,
          poll_interval_sec=$6, next_poll_at=CASE WHEN $4 THEN LEAST(next_poll_at, now()) ELSE next_poll_at END,
          updated_at=now()
       WHERE id=$1 RETURNING *`,
      [
        id,
        dto.groupId === undefined ? source.group_id : dto.groupId || null,
        dto.name?.trim() ?? source.name,
        dto.enabled ?? source.enabled,
        dto.priority ?? source.priority,
        dto.pollIntervalSec ?? source.poll_interval_sec,
      ],
    );
    return result.rows[0];
  }

  async deleteSource(id: string) {
    const current = await this.db.query<{
      id: string;
      name: string;
      provider: string | null;
      provider_source_id: string | null;
    }>(
      `SELECT s.id, s.name, b.provider, b.provider_source_id
       FROM sources s
       LEFT JOIN LATERAL (
         SELECT provider, provider_source_id
         FROM source_provider_bindings b0
         WHERE b0.source_id=s.id AND b0.enabled
         ORDER BY b0.priority LIMIT 1
       ) b ON true
       WHERE s.id=$1`,
      [id],
    );
    if (!current.rowCount) throw new NotFoundException("公众号不存在");

    const binding = current.rows[0];
    let providerDeleted: boolean | null = null;
    if (binding.provider === "mp2rss" && binding.provider_source_id) {
      await this.mp2rss.unsubscribe(binding.provider_source_id);
      providerDeleted = true;
    }

    const deleted = await this.db.transaction(async (client) => {
      const source = await client.query<{ id: string; name: string }>(
        "SELECT id, name FROM sources WHERE id=$1 FOR UPDATE",
        [id],
      );
      if (!source.rowCount) throw new NotFoundException("公众号不存在");

      const documents = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM documents WHERE source_id=$1",
        [id],
      );
      await client.query(
        `DELETE FROM outbox_events
         WHERE aggregate_id IN (SELECT id FROM documents WHERE source_id=$1)`,
        [id],
      );
      await client.query("DELETE FROM sources WHERE id=$1", [id]);

      return {
        deleted: true,
        id,
        name: source.rows[0].name,
        deleted_documents: Number(documents.rows[0]?.count ?? 0),
      };
    });
    return { ...deleted, provider_deleted: providerDeleted };
  }

  private async upsertMp2RssSubscription(
    client: PoolClient,
    subscription: Mp2RssSubscription,
    options: {
      groupId: string | null;
      pollIntervalSec: number;
      priority: number;
      conflictIfBound: boolean;
    },
  ) {
    const providerSourceId = String(subscription.mpId);
    const configPatch = JSON.stringify({
      mp_id: subscription.mpId,
      mp_name: subscription.mpName,
      mp_avatar_url: subscription.mpAvatarUrl,
    });

    const existingBinding = await client.query<{
      binding_id: string;
      source_id: string;
    }>(
      `SELECT id AS binding_id, source_id
       FROM source_provider_bindings
       WHERE provider='mp2rss' AND provider_source_id=$1
       FOR UPDATE`,
      [providerSourceId],
    );

    if (existingBinding.rowCount) {
      if (options.conflictIfBound) {
        throw new ConflictException(`公众号「${subscription.mpName}」已订阅`);
      }
      const { binding_id: bindingId, source_id: sourceId } = existingBinding.rows[0];
      const updatedSource = await client.query(
        `UPDATE sources
         SET name=$2,
             group_id=COALESCE(group_id, $3),
             updated_at=now()
         WHERE id=$1
         RETURNING *`,
        [sourceId, subscription.mpName, options.groupId],
      );
      await client.query(
        `UPDATE source_provider_bindings
         SET enabled=true,
             provider_config=provider_config || $2::jsonb,
             updated_at=now()
         WHERE id=$1`,
        [bindingId, configPatch],
      );
      return { action: "updated" as const, source: updatedSource.rows[0], bindingId };
    }

    const manualMatch = await client.query<{ id: string }>(
      `SELECT s.id
       FROM sources s
       WHERE s.platform='wechat_mp' AND lower(s.name)=lower($1)
         AND NOT EXISTS (
           SELECT 1 FROM source_provider_bindings b
           WHERE b.source_id=s.id AND b.provider='mp2rss'
         )
       ORDER BY s.created_at
       LIMIT 1 FOR UPDATE`,
      [subscription.mpName],
    );

    const bindingId = createId("bind");
    if (manualMatch.rowCount) {
      const sourceId = manualMatch.rows[0].id;
      const linkedSource = await client.query(
        `UPDATE sources
         SET name=$2,
             group_id=COALESCE(group_id, $3),
             enabled=true,
             poll_interval_sec=$4,
             next_poll_at=now(),
             updated_at=now()
         WHERE id=$1
         RETURNING *`,
        [sourceId, subscription.mpName, options.groupId, options.pollIntervalSec],
      );
      await client.query(
        `INSERT INTO source_provider_bindings(
           id, source_id, provider, provider_source_id, priority, status, provider_config
         ) VALUES($1,$2,'mp2rss',$3,10,'active',$4::jsonb)`,
        [bindingId, sourceId, providerSourceId, configPatch],
      );
      await client.query(
        `INSERT INTO ingestion_cursors(binding_id, cursor_type)
         VALUES($1,'published_at')
         ON CONFLICT(binding_id) DO NOTHING`,
        [bindingId],
      );
      return { action: "linked" as const, source: linkedSource.rows[0], bindingId };
    }

    const sourceId = createId("src");
    const createdSource = await client.query(
      `INSERT INTO sources(
         id, group_id, platform, name, canonical_key, priority, poll_interval_sec, next_poll_at
       ) VALUES($1,$2,'wechat_mp',$3,$4,$5,$6,now()) RETURNING *`,
      [
        sourceId,
        options.groupId,
        subscription.mpName,
        `mp2rss:${subscription.mpId}`,
        options.priority,
        options.pollIntervalSec,
      ],
    );
    await client.query(
      `INSERT INTO source_provider_bindings(
         id, source_id, provider, provider_source_id, priority, status, provider_config
       ) VALUES($1,$2,'mp2rss',$3,10,'active',$4::jsonb)`,
      [bindingId, sourceId, providerSourceId, configPatch],
    );
    await client.query(
      `INSERT INTO ingestion_cursors(binding_id, cursor_type) VALUES($1,'published_at')`,
      [bindingId],
    );
    return { action: "created" as const, source: createdSource.rows[0], bindingId };
  }
}
