import { ConflictException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";
import { createId } from "../common/id";
import { WeRssProvider } from "../providers/werss.provider";
import { RssProvider } from "../providers/rss.provider";
import {
  BindWeRssSourceDto,
  CreateGroupDto,
  CreateRssSourceDto,
  CreateSourceDto,
  UpdateGroupDto,
  UpdateRssBindingDto,
  UpdateSourceDto,
} from "./sources.dto";

@Injectable()
export class SourcesService {
  constructor(
    private readonly db: PostgresService,
    private readonly werss: WeRssProvider,
    @Optional() private readonly rss?: RssProvider,
  ) {}

  async listGroups() {
    const result = await this.db.query(
      `SELECT g.*, count(s.id)::int AS source_count,
              count(s.id) FILTER (WHERE s.enabled)::int AS enabled_source_count
       FROM source_groups g LEFT JOIN sources s ON s.group_id = g.id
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

  async createSource(dto: CreateSourceDto) {
    try {
      const configuredDelay = Number(process.env.INITIAL_SOURCE_SYNC_DELAY_SEC ?? 240);
      const initialSyncDelaySec = Number.isFinite(configuredDelay) ? Math.max(60, configuredDelay) : 240;
      const externalSourceId = dto.providerSourceId.trim();
      const providerSourceId = await this.werss.registerSource({
        providerSourceId: externalSourceId,
        name: dto.name,
        description: dto.description,
        avatarUrl: dto.avatarUrl,
      });
      return await this.db.transaction(async (client) => {
        const id = createId("src");
        const bindingId = createId("bind");
        const canonicalKey = dto.canonicalKey?.trim() || `wechat_mp:${externalSourceId}`;
        const source = await client.query(
          `INSERT INTO sources(
             id, group_id, platform, name, canonical_key, priority, poll_interval_sec, next_poll_at
           ) VALUES ($1,$2,'wechat_mp',$3,$4,$5,$6,now() + ($7 * interval '1 second')) RETURNING *`,
          [id, dto.groupId || null, dto.name.trim(), canonicalKey, dto.priority ?? 100,
            dto.pollIntervalSec ?? 3600, initialSyncDelaySec],
        );
        await client.query(
          `INSERT INTO source_provider_bindings(
             id, source_id, provider, provider_source_id, priority, status
           ) VALUES ($1,$2,'werss',$3,10,'syncing')`,
          [bindingId, id, providerSourceId],
        );
        await client.query(
          `INSERT INTO ingestion_cursors(binding_id, cursor_type) VALUES ($1, 'published_at')`,
          [bindingId],
        );
        return { ...source.rows[0], binding_id: bindingId, provider: "werss" };
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new ConflictException("该公众号已添加");
      }
      throw error;
    }
  }

  async createRssSource(dto: CreateRssSourceDto) {
    if (!this.rss) throw new NotFoundException("RSS Provider 不可用");
    const resolved = (await this.rss.resolveSource(dto.feedUrl))[0];
    const feedUrl = resolved.providerSourceId;
    const name = dto.name?.trim() || resolved.name;
    try {
      return await this.db.transaction(async (client) => {
        const id = createId("src");
        const bindingId = createId("bind");
        const source = await client.query(
          `INSERT INTO sources(
             id, group_id, platform, name, canonical_key, priority, poll_interval_sec, next_poll_at
           ) VALUES($1,$2,'wechat_mp',$3,$4,$5,$6,now()) RETURNING *`,
          [id, dto.groupId || null, name, `rss_feed:${feedUrl}`, dto.priority ?? 100, dto.pollIntervalSec ?? 3600],
        );
        await client.query(
          `INSERT INTO source_provider_bindings(
             id, source_id, provider, provider_source_id, priority, status, provider_config
           ) VALUES($1,$2,'rss',$3,10,'active',$4::jsonb)`,
          [bindingId, id, feedUrl, JSON.stringify({ feed_title: resolved.name })],
        );
        await client.query(
          `INSERT INTO ingestion_cursors(binding_id, cursor_type) VALUES($1,'published_at')`,
          [bindingId],
        );
        return { ...source.rows[0], binding_id: bindingId, provider: "rss", provider_source_id: feedUrl };
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new ConflictException("该 RSS 订阅源已添加");
      throw error;
    }
  }

  async updateRssBinding(id: string, dto: UpdateRssBindingDto) {
    if (!this.rss) throw new NotFoundException("RSS Provider 不可用");
    const resolved = (await this.rss.resolveSource(dto.feedUrl))[0];
    try {
      return await this.db.transaction(async (client) => {
        const result = await client.query(
          `UPDATE source_provider_bindings b SET provider_source_id=$2,
             provider_config=jsonb_set(provider_config, '{feed_title}', to_jsonb($3::text), true),
             status='active', last_error=NULL, updated_at=now()
           FROM sources s
           WHERE b.source_id=s.id AND b.source_id=$1 AND b.provider='rss'
           RETURNING b.id AS binding_id, b.source_id, b.provider, b.provider_source_id, b.status`,
          [id, resolved.providerSourceId, resolved.name],
        );
        if (!result.rowCount) throw new NotFoundException("RSS 订阅不存在");
        await client.query(
          "UPDATE sources SET canonical_key=$2, next_poll_at=now(), updated_at=now() WHERE id=$1",
          [id, `rss_feed:${resolved.providerSourceId}`],
        );
        return result.rows[0];
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new ConflictException("该 RSS 订阅源已被其他来源使用");
      throw error;
    }
  }

  async bindWeRss(id: string, dto: BindWeRssSourceDto) {
    const candidate = await this.db.query<{ id: string; name: string; has_binding: boolean }>(
      `SELECT s.id, s.name,
              EXISTS(SELECT 1 FROM source_provider_bindings b WHERE b.source_id=s.id) AS has_binding
       FROM sources s WHERE s.id=$1`,
      [id],
    );
    if (!candidate.rowCount) throw new NotFoundException("公众号不存在");
    if (candidate.rows[0].has_binding) throw new ConflictException("该公众号已经关联了同步订阅");

    const externalSourceId = dto.providerSourceId.trim();
    const providerSourceId = await this.werss.registerSource({
      providerSourceId: externalSourceId,
      name: candidate.rows[0].name,
      description: dto.description,
      avatarUrl: dto.avatarUrl,
    });
    const configuredDelay = Number(process.env.INITIAL_SOURCE_SYNC_DELAY_SEC ?? 240);
    const initialSyncDelaySec = Number.isFinite(configuredDelay) ? Math.max(60, configuredDelay) : 240;

    try {
      return await this.db.transaction(async (client) => {
        const source = await client.query<{ id: string; name: string }>(
          "SELECT id, name FROM sources WHERE id=$1 FOR UPDATE",
          [id],
        );
        if (!source.rowCount) throw new NotFoundException("公众号不存在");

        const existingBinding = await client.query<{ source_id: string }>(
          `SELECT source_id FROM source_provider_bindings
           WHERE source_id=$1 OR (provider='werss' AND provider_source_id=$2)
           LIMIT 1`,
          [id, providerSourceId],
        );
        if (existingBinding.rowCount) {
          if (existingBinding.rows[0].source_id === id) {
            throw new ConflictException("该公众号已经关联了同步订阅");
          }
          throw new ConflictException("该 WeRSS 订阅已关联到其他公众号");
        }

        const bindingId = createId("bind");
        await client.query(
          `INSERT INTO source_provider_bindings(
             id, source_id, provider, provider_source_id, priority, status
           ) VALUES($1,$2,'werss',$3,10,'syncing')`,
          [bindingId, id, providerSourceId],
        );
        await client.query(
          `INSERT INTO ingestion_cursors(binding_id, cursor_type) VALUES($1,'published_at')`,
          [bindingId],
        );
        const updated = await client.query(
          `UPDATE sources SET enabled=true,
             next_poll_at=now() + ($2 * interval '1 second'), updated_at=now()
           WHERE id=$1 RETURNING *`,
          [id, initialSyncDelaySec],
        );
        return {
          ...updated.rows[0],
          binding_id: bindingId,
          provider: "werss",
          provider_source_id: providerSourceId,
          provider_status: "syncing",
          upgraded_from_manual: true,
        };
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new ConflictException("该 WeRSS 订阅已关联到其他公众号");
      }
      throw error;
    }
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
    let providerDeleted: boolean | null = binding.provider === "rss" ? true : null;
    let providerWarning: string | undefined;
    if (binding.provider === "werss" && binding.provider_source_id) {
      try {
        await this.werss.unregisterSource(binding.provider_source_id);
        providerDeleted = true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/不存在|not found|404/i.test(message)) {
          providerDeleted = true;
        } else {
          providerDeleted = false;
          providerWarning = `WeRSS 取消订阅失败：${message}`;
        }
      }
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
    return { ...deleted, provider_deleted: providerDeleted, provider_warning: providerWarning };
  }
}
