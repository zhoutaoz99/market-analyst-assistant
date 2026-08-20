import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";
import { createId } from "../common/id";
import { WeRssProvider } from "../providers/werss.provider";
import { CreateGroupDto, CreateSourceDto, UpdateGroupDto, UpdateSourceDto } from "./sources.dto";

@Injectable()
export class SourcesService {
  constructor(
    private readonly db: PostgresService,
    private readonly werss: WeRssProvider,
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

  async archiveSource(id: string) {
    const result = await this.db.query(
      `UPDATE sources SET enabled=false, updated_at=now() WHERE id=$1 RETURNING id`,
      [id],
    );
    if (!result.rowCount) throw new NotFoundException("公众号不存在");
    return { archived: true };
  }
}
