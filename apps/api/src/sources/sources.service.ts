import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { PoolClient } from "pg";
import { createId } from "../common/id";
import { buildWebSourceCanonicalKey, validatePublicWebUrl } from "../common/web-domain";
import { PostgresService } from "../data/postgres.service";
import { Mp2RssProvider, Mp2RssSubscription } from "../providers/mp2rss.provider";
import { DEFAULT_MP2RSS_POLL_INTERVAL_SEC, SettingsService } from "../settings/settings.service";
import { DEFAULT_TENANT_ID } from "../tenants/tenant.types";
import {
  BatchDeleteSourcesDto,
  BatchResetSourcesDto,
  CreateGroupDto,
  CreateMp2RssSourceDto,
  CreateWebSourceDto,
  ResetSourceDto,
  SyncMp2RssSubscriptionsDto,
  UpdateGroupDto,
  UpdateSourceDto,
} from "./sources.dto";

export { DEFAULT_MP2RSS_POLL_INTERVAL_SEC };
export const MCP_SYNC_ACTIVE_WINDOW_MINUTES = 30;

@Injectable()
export class SourcesService {
  constructor(
    private readonly db: PostgresService,
    private readonly mp2rss: Mp2RssProvider,
    private readonly settings: SettingsService,
  ) {}

  async listGroups(tenantId = DEFAULT_TENANT_ID) {
    const result = await this.db.query(
      `SELECT g.*, count(ts.id)::int AS source_count,
              count(ts.id) FILTER (WHERE ts.enabled)::int AS enabled_source_count
       FROM source_groups g
       LEFT JOIN tenant_sources ts
         ON ts.group_id = g.id AND ts.tenant_id = $1
       WHERE g.tenant_id = $1
       GROUP BY g.id ORDER BY g.created_at`,
      [tenantId],
    );
    return result.rows;
  }

  async createGroup(tenantId: string, dto: CreateGroupDto) {
    try {
      const result = await this.db.query(
        `INSERT INTO source_groups(id, tenant_id, name, description, color)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [createId("grp"), tenantId, dto.name.trim(), dto.description?.trim() ?? "", dto.color ?? "#16a085"],
      );
      return result.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new ConflictException("分组名称已存在");
      throw error;
    }
  }

  async updateGroup(tenantId: string, id: string, dto: UpdateGroupDto) {
    try {
      const result = await this.db.query(
        `UPDATE source_groups SET name=$3, description=$4, color=$5, updated_at=now()
         WHERE id=$1 AND tenant_id=$2 RETURNING *`,
        [id, tenantId, dto.name.trim(), dto.description?.trim() ?? "", dto.color ?? "#16a085"],
      );
      if (!result.rowCount) throw new NotFoundException("分组不存在");
      return result.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new ConflictException("分组名称已存在");
      throw error;
    }
  }

  async deleteGroup(tenantId: string, id: string) {
    const result = await this.db.query(
      "DELETE FROM source_groups WHERE id=$1 AND tenant_id=$2 RETURNING id",
      [id, tenantId],
    );
    if (!result.rowCount) throw new NotFoundException("分组不存在");
    return { deleted: true };
  }

  async listSources(tenantId = DEFAULT_TENANT_ID, groupId?: string) {
    const result = await this.db.query(
      `SELECT s.id,
              ts.group_id,
              s.platform,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS name,
              s.canonical_key,
              ts.enabled,
              ts.priority,
              s.poll_interval_sec,
              s.next_poll_at,
              s.last_document_at,
              ts.created_at,
              ts.updated_at,
              g.name AS group_name,
              g.color AS group_color,
              b.id AS binding_id,
              b.provider,
              b.provider_source_id,
              b.provider_config->>'mp_avatar_url' AS avatar_url,
              b.provider_config->>'site_url' AS site_url,
              NULLIF(btrim(b.provider_config->>'site_name'), '') AS site_name,
              b.provider_config->>'profile_status' AS profile_status,
              b.provider_config->>'skill' AS skill,
              b.provider_config->>'skill_version' AS skill_version,
              b.provider_config->>'skill_origin' AS skill_origin,
              CASE WHEN b.provider = 'mcp' THEN b.provider_config ELSE NULL END AS provider_config,
              CASE
                WHEN b.provider = 'mcp'
                 AND ts.enabled
                 AND s.enabled
                 AND b.sync_active_at IS NOT NULL
                 AND b.sync_active_at > now() - interval '${MCP_SYNC_ACTIVE_WINDOW_MINUTES} minutes'
                THEN 'syncing'
                ELSE COALESCE(b.status, 'manual')
              END AS provider_status,
              b.last_success_at,
              b.last_sync_created,
              b.last_error_at,
              b.last_error,
              (SELECT count(*)::int FROM documents d
               WHERE d.source_id = s.id
                 AND (d.owner_tenant_id = $1 OR d.owner_tenant_id IS NULL)
                 AND NOT EXISTS (
                   SELECT 1 FROM tenant_document_exclusions ex
                   WHERE ex.tenant_id = $1 AND ex.document_id = d.id
                 )) AS document_count
       FROM tenant_sources ts
       JOIN sources s ON s.id = ts.source_id
       LEFT JOIN source_groups g ON g.id = ts.group_id AND g.tenant_id = $1
       LEFT JOIN LATERAL (
         SELECT * FROM source_provider_bindings b0 WHERE b0.source_id = s.id AND b0.enabled
         ORDER BY b0.priority LIMIT 1
       ) b ON true
       WHERE ts.tenant_id = $1 AND ($2::text IS NULL OR ts.group_id = $2)
       ORDER BY ts.enabled DESC, ts.priority, COALESCE(NULLIF(ts.alias_name, ''), s.name)`,
      [tenantId, groupId ?? null],
    );
    return result.rows;
  }

  async createMp2RssSource(
    tenantId: string,
    dto: CreateMp2RssSourceDto,
    actorUserId?: string,
  ) {
    if (dto.groupId) {
      await this.assertGroupBelongsToTenant(tenantId, dto.groupId);
    }
    const [subscription, mp2rssConfig] = await Promise.all([
      this.mp2rss.subscribeByArticleUrl(dto.articleUrl),
      this.settings.get("mp2rss"),
    ]);
    try {
      return await this.db.transaction(async (client) => {
        const upserted = await this.upsertMp2RssSubscription(client, subscription, {
          pollIntervalSec: mp2rssConfig.pollIntervalSec,
          priority: dto.priority ?? 100,
        });
        const sourceId = String(upserted.source.id);

        const existingLink = await client.query<{ id: string }>(
          "SELECT id FROM tenant_sources WHERE tenant_id = $1 AND source_id = $2",
          [tenantId, sourceId],
        );
        if (existingLink.rowCount) {
          throw new ConflictException(`公众号「${subscription.mpName}」已订阅`);
        }

        const linkRes = await client.query(
          `INSERT INTO tenant_sources(id, tenant_id, source_id, group_id, enabled, priority, created_by_user_id)
           VALUES ($1, $2, $3, $4, TRUE, $5, $6)
           RETURNING *`,
          [
            createId("tsrc"),
            tenantId,
            sourceId,
            dto.groupId || null,
            dto.priority ?? 100,
            actorUserId ?? null,
          ],
        );
        const link = linkRes.rows[0] as Record<string, unknown>;

        return {
          ...upserted.source,
          group_id: link.group_id ?? null,
          enabled: link.enabled ?? true,
          priority: link.priority ?? (dto.priority ?? 100),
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

  async createWebSource(
    tenantId: string,
    dto: CreateWebSourceDto,
    actorUserId?: string,
  ) {
    if (dto.groupId) {
      await this.assertGroupBelongsToTenant(tenantId, dto.groupId);
    }
    const validated = validatePublicWebUrl(dto.siteUrl);
    if (!validated) {
      throw new BadRequestException("请输入有效的公网网站 URL（仅支持 http/https 且禁止私网/IP/localhost）");
    }

    const canonicalKey = buildWebSourceCanonicalKey(
      tenantId,
      validated.hostname,
      validated.normalizedPath,
    );
    const customName = dto.name?.trim() || null;
    const displayName = customName || validated.hostname;
    const aliasName = customName && customName !== validated.hostname ? customName : null;
    const pollIntervalSec = Math.min(Math.max(Math.trunc(dto.pollIntervalSec ?? 1800), 300), 86_400);
    const priority = dto.priority ?? 100;
    const allowedHosts = Array.from(new Set([validated.hostname, validated.registrableDomain]));
    const initialProfile = {
      site_url: validated.normalizedEntryUrl,
      site_name: customName,
      allowed_hosts: allowedHosts,
      encoding: "utf-8",
      strategy: ["rss", "list", "daily_archive"],
      channels: [],
      detail: {},
      profile_version: 1,
      profile_status: "pending",
      skill: null,
      skill_version: null,
      skill_origin: null,
    };

    try {
      return await this.db.transaction(async (client) => {
        const existing = await client.query<{ id: string }>(
          "SELECT id FROM sources WHERE canonical_key = $1 FOR UPDATE",
          [canonicalKey],
        );
        if (existing.rowCount) {
          throw new ConflictException(`网站来源「${validated.normalizedEntryUrl}」已在当前工作空间登记`);
        }

        const sourceId = createId("src");
        const bindingId = createId("bnd");
        const insertedSource = await client.query<Record<string, unknown>>(
          `INSERT INTO sources(
             id, platform, name, canonical_key, enabled, priority, poll_interval_sec, next_poll_at
           ) VALUES($1, 'web_site', $2, $3, TRUE, $4, $5, now())
           RETURNING *`,
          [sourceId, displayName, canonicalKey, priority, pollIntervalSec],
        );
        await client.query(
          `INSERT INTO source_provider_bindings(
             id, source_id, provider, provider_source_id, priority, enabled, status, provider_config
           ) VALUES($1, $2, 'mcp', $3, 100, TRUE, 'active', $4::jsonb)`,
          [bindingId, sourceId, canonicalKey, JSON.stringify(initialProfile)],
        );
        await client.query(
          `INSERT INTO ingestion_cursors(binding_id, cursor_type, cursor_value)
           VALUES($1, 'published_at', '{}'::jsonb)
           ON CONFLICT(binding_id) DO NOTHING`,
          [bindingId],
        );
        const linkRes = await client.query<Record<string, unknown>>(
          `INSERT INTO tenant_sources(id, tenant_id, source_id, group_id, enabled, priority, created_by_user_id, alias_name)
           VALUES($1, $2, $3, $4, TRUE, $5, $6, $7)
           RETURNING *`,
          [createId("tsrc"), tenantId, sourceId, dto.groupId || null, priority, actorUserId ?? null, aliasName],
        );
        const link = linkRes.rows[0] ?? {};

        return {
          ...insertedSource.rows[0],
          group_id: link.group_id ?? null,
          enabled: link.enabled ?? true,
          priority: link.priority ?? priority,
          binding_id: bindingId,
          provider: "mcp",
          provider_source_id: canonicalKey,
          provider_status: "active",
          site_url: validated.normalizedEntryUrl,
          site_name: customName,
          profile_status: "pending",
          skill: null,
          provider_config: initialProfile,
          action: "created" as const,
        };
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new ConflictException(`网站来源「${validated.normalizedEntryUrl}」已在当前工作空间登记`);
      }
      throw error;
    }
  }

  async syncMp2RssSubscriptions(
    tenantId: string,
    dto: SyncMp2RssSubscriptionsDto = {},
    actorUserId?: string,
  ) {
    if (dto.groupId) {
      await this.assertGroupBelongsToTenant(tenantId, dto.groupId);
    }
    const [subscriptions, mp2rssConfig] = await Promise.all([
      this.mp2rss.listSubscriptions(),
      this.settings.get("mp2rss"),
    ]);
    return this.db.transaction(async (client) => {
      let created = 0;
      let linked = 0;
      let updated = 0;
      for (const subscription of subscriptions) {
        const result = await this.upsertMp2RssSubscription(client, subscription, {
          pollIntervalSec: mp2rssConfig.pollIntervalSec,
          priority: 100,
        });
        const sourceId = String(result.source.id);
        const existingTenantLink = await client.query<{ id: string }>(
          "SELECT id FROM tenant_sources WHERE tenant_id = $1 AND source_id = $2",
          [tenantId, sourceId],
        );
        if (!existingTenantLink.rowCount) {
          await client.query(
            `INSERT INTO tenant_sources(id, tenant_id, source_id, group_id, enabled, priority, created_by_user_id)
             VALUES ($1, $2, $3, $4, TRUE, 100, $5)
             ON CONFLICT (tenant_id, source_id) DO NOTHING`,
            [createId("tsrc"), tenantId, sourceId, dto.groupId || null, actorUserId ?? null],
          );
          if (result.action === "created") created += 1;
          else linked += 1;
        } else {
          if (dto.groupId) {
            await client.query(
              `UPDATE tenant_sources
               SET group_id = COALESCE(group_id, $3), updated_at = now()
               WHERE tenant_id = $1 AND source_id = $2`,
              [tenantId, sourceId, dto.groupId],
            );
          }
          updated += 1;
        }
      }
      return {
        total: subscriptions.length,
        created,
        linked,
        updated,
      };
    });
  }

  async updateSource(tenantId: string, id: string, dto: UpdateSourceDto) {
    const current = await this.db.query<{
      ts_id: string;
      source_id: string;
      group_id: string | null;
      alias_name: string | null;
      enabled: boolean;
      priority: number;
      global_name: string;
    }>(
      `SELECT ts.id AS ts_id, ts.source_id, ts.group_id, ts.alias_name, ts.enabled, ts.priority,
              s.name AS global_name
       FROM tenant_sources ts
       JOIN sources s ON s.id = ts.source_id
       WHERE ts.tenant_id = $1 AND ts.source_id = $2`,
      [tenantId, id],
    );
    if (!current.rowCount) throw new NotFoundException("公众号不存在");
    const row = current.rows[0];

    if (dto.groupId) {
      await this.assertGroupBelongsToTenant(tenantId, dto.groupId);
    }

    const nextGroupId = dto.groupId === undefined ? row.group_id : dto.groupId || null;
    const nextEnabled = dto.enabled ?? row.enabled;
    const nextPriority = dto.priority ?? row.priority;
    const nextAliasName =
      dto.name === undefined
        ? row.alias_name
        : dto.name.trim() === row.global_name
          ? null
          : dto.name.trim();

    await this.db.transaction(async (client) => {
      await client.query(
        `UPDATE tenant_sources
         SET group_id = $3, alias_name = $4, enabled = $5, priority = $6, updated_at = now()
         WHERE tenant_id = $1 AND source_id = $2`,
        [tenantId, id, nextGroupId, nextAliasName, nextEnabled, nextPriority],
      );

      await client.query(
        `UPDATE sources
         SET enabled = EXISTS (SELECT 1 FROM tenant_sources ts2 WHERE ts2.source_id = $1 AND ts2.enabled = TRUE),
             next_poll_at = CASE WHEN $2 THEN LEAST(next_poll_at, now()) ELSE next_poll_at END,
             updated_at = now()
         WHERE id = $1`,
        [id, nextEnabled],
      );
    });

    const refreshed = await this.listSources(tenantId);
    return refreshed.find((item) => item.id === id) ?? { id, group_id: nextGroupId, enabled: nextEnabled };
  }

  async deleteSource(tenantId: string, id: string) {
    const current = await this.db.query<{
      id: string;
      name: string;
      provider: string | null;
      provider_source_id: string | null;
    }>(
      `SELECT s.id,
              COALESCE(NULLIF(ts.alias_name, ''), s.name) AS name,
              b.provider,
              b.provider_source_id
       FROM tenant_sources ts
       JOIN sources s ON s.id = ts.source_id
       LEFT JOIN LATERAL (
         SELECT provider, provider_source_id
         FROM source_provider_bindings b0
         WHERE b0.source_id = s.id AND b0.enabled
         ORDER BY b0.priority LIMIT 1
       ) b ON true
       WHERE ts.tenant_id = $1 AND ts.source_id = $2`,
      [tenantId, id],
    );
    if (!current.rowCount) throw new NotFoundException("公众号不存在");

    const binding = current.rows[0];

    const txResult = await this.db.transaction(async (client) => {
      const link = await client.query<{ id: string }>(
        "SELECT id FROM tenant_sources WHERE tenant_id = $1 AND source_id = $2 FOR UPDATE",
        [tenantId, id],
      );
      if (!link.rowCount) throw new NotFoundException("公众号不存在");

      const visibleDocs = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM documents d
         WHERE d.source_id = $2
           AND (d.owner_tenant_id = $1 OR d.owner_tenant_id IS NULL)
           AND NOT EXISTS (
             SELECT 1 FROM tenant_document_exclusions ex
             WHERE ex.tenant_id = $1 AND ex.document_id = d.id
           )`,
        [tenantId, id],
      );

      // Remove tenant subscription and tenant-owned documents/exclusions
      await client.query(
        "DELETE FROM tenant_sources WHERE tenant_id = $1 AND source_id = $2",
        [tenantId, id],
      );
      await client.query(
        `DELETE FROM outbox_events
         WHERE aggregate_id IN (SELECT id FROM documents WHERE source_id = $2 AND owner_tenant_id = $1)`,
        [tenantId, id],
      );
      await client.query(
        "DELETE FROM documents WHERE source_id = $2 AND owner_tenant_id = $1",
        [tenantId, id],
      );
      await client.query(
        `DELETE FROM tenant_document_exclusions
         WHERE tenant_id = $1 AND document_id IN (SELECT id FROM documents WHERE source_id = $2)`,
        [tenantId, id],
      );

      // Check whether any other tenant still references this global source (ADR-1)
      const remainingTenants = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM tenant_sources WHERE source_id = $1",
        [id],
      );
      const remainingPrivateDocs = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM documents WHERE source_id = $1 AND owner_tenant_id IS NOT NULL",
        [id],
      );
      const shouldCleanupGlobal =
        (remainingTenants.rows[0]?.count ?? 0) === 0 &&
        (remainingPrivateDocs.rows[0]?.count ?? 0) === 0;

      if (!shouldCleanupGlobal) {
        await client.query(
          `UPDATE sources
           SET enabled = EXISTS (SELECT 1 FROM tenant_sources ts2 WHERE ts2.source_id = $1 AND ts2.enabled = TRUE),
               updated_at = now()
           WHERE id = $1`,
          [id],
        );
      }

      return {
        shouldCleanupGlobal,
        deletedDocuments: Number(visibleDocs.rows[0]?.count ?? 0),
      };
    });

    let providerDeleted: boolean | null = false;
    if (txResult.shouldCleanupGlobal) {
      if (binding.provider === "mp2rss" && binding.provider_source_id) {
        await this.mp2rss.unsubscribe(binding.provider_source_id);
        providerDeleted = true;
      } else {
        providerDeleted = null;
      }
      await this.db.transaction(async (client) => {
        // Re-check before removing global source to guard against concurrent re-subscribe
        const recheck = await client.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM tenant_sources WHERE source_id = $1",
          [id],
        );
        if ((recheck.rows[0]?.count ?? 0) === 0) {
          await client.query(
            `DELETE FROM outbox_events
             WHERE aggregate_id IN (SELECT id FROM documents WHERE source_id = $1)`,
            [id],
          );
          await client.query("DELETE FROM sources WHERE id = $1", [id]);
        }
      });
    }

    return {
      deleted: true,
      id,
      name: binding.name,
      deleted_documents: txResult.deletedDocuments,
      provider_deleted: providerDeleted,
    };
  }

  async resetSource(
    tenantId: string,
    id: string,
    dto: ResetSourceDto = {},
    actorUserId?: string,
  ) {
    return this.db.transaction(async (client) => {
      const current = await client.query<{
        id: string;
        name: string;
        alias_name: string | null;
        platform: string;
        binding_id: string | null;
        provider: string | null;
        binding_status: string | null;
        provider_config: Record<string, unknown> | null;
      }>(
        `SELECT s.id,
                COALESCE(NULLIF(ts.alias_name, ''), s.name) AS name,
                NULLIF(btrim(ts.alias_name), '') AS alias_name,
                s.platform,
                b.id AS binding_id,
                b.provider,
                b.status AS binding_status,
                b.provider_config
         FROM tenant_sources ts
         JOIN sources s ON s.id = ts.source_id
         LEFT JOIN LATERAL (
           SELECT id, provider, status, provider_config
           FROM source_provider_bindings b0
           WHERE b0.source_id = s.id AND b0.enabled
           ORDER BY b0.priority LIMIT 1
         ) b ON true
         WHERE ts.tenant_id = $1 AND ts.source_id = $2
         FOR UPDATE OF ts, s`,
        [tenantId, id],
      );
      if (!current.rowCount) throw new NotFoundException("订阅源不存在");

      const binding = current.rows[0];
      if (binding.provider === "mp2rss" && binding.binding_status === "syncing") {
        throw new ConflictException("该公众号正在同步中，请等待本次同步完成后再清空");
      }

      const visibleDocs = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM documents d
         WHERE d.source_id = $2
           AND (d.owner_tenant_id = $1 OR d.owner_tenant_id IS NULL)
           AND NOT EXISTS (
             SELECT 1 FROM tenant_document_exclusions ex
             WHERE ex.tenant_id = $1 AND ex.document_id = d.id
           )`,
        [tenantId, id],
      );
      const clearedDocuments = Number(visibleDocs.rows[0]?.count ?? 0);

      const otherTenantsRes = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM tenant_sources WHERE source_id = $1 AND tenant_id <> $2",
        [id, tenantId],
      );
      const sharedWithOtherTenants = Number(otherTenantsRes.rows[0]?.count ?? 0) > 0;

      // Always clear this tenant's private documents and tombstones for the source
      await client.query(
        `DELETE FROM outbox_events
         WHERE aggregate_id IN (SELECT id FROM documents WHERE source_id = $2 AND owner_tenant_id = $1)`,
        [tenantId, id],
      );
      await client.query(
        "DELETE FROM documents WHERE source_id = $2 AND owner_tenant_id = $1",
        [tenantId, id],
      );
      await client.query(
        "DELETE FROM tenant_document_tombstones WHERE tenant_id = $1 AND source_id = $2",
        [tenantId, id],
      );

      let resetProfile = false;
      let effectiveName = binding.name;

      if (sharedWithOtherTenants) {
        // Shared source (ADR-1): hide shared documents for this tenant without affecting other tenants
        await client.query(
          `INSERT INTO tenant_document_exclusions(tenant_id, document_id, excluded_by_user_id)
           SELECT $1, d.id, $3
           FROM documents d
           WHERE d.source_id = $2 AND d.owner_tenant_id IS NULL
           ON CONFLICT (tenant_id, document_id) DO NOTHING`,
          [tenantId, id, actorUserId ?? null],
        );
      } else {
        // Exclusive source: physically clear shared documents, tombstones, receipts, cursors, and sync state
        await client.query(
          `DELETE FROM outbox_events
           WHERE aggregate_id IN (SELECT id FROM documents WHERE source_id = $1 AND owner_tenant_id IS NULL)`,
          [id],
        );
        await client.query(
          "DELETE FROM documents WHERE source_id = $1 AND owner_tenant_id IS NULL",
          [id],
        );
        await client.query(
          "DELETE FROM document_tombstones WHERE source_id = $1",
          [id],
        );
        await client.query(
          `UPDATE sources
           SET last_document_at = NULL,
               next_poll_at = now(),
               updated_at = now()
           WHERE id = $1`,
          [id],
        );

        if (binding.binding_id) {
          await client.query(
            "DELETE FROM provider_receipts WHERE binding_id = $1",
            [binding.binding_id],
          );
          await client.query(
            `UPDATE ingestion_cursors
             SET cursor_value = '{}'::jsonb,
                 last_seen_published_at = NULL,
                 last_successful_poll_at = NULL,
                 last_error_at = NULL,
                 consecutive_failures = 0,
                 updated_at = now()
             WHERE binding_id = $1`,
            [binding.binding_id],
          );

          if (binding.provider === "mcp" && dto.resetProfile) {
            const currentCfg =
              binding.provider_config && typeof binding.provider_config === "object" && !Array.isArray(binding.provider_config)
                ? binding.provider_config
                : {};
            const siteUrl = typeof currentCfg.site_url === "string" ? currentCfg.site_url : "";
            const validated = siteUrl ? validatePublicWebUrl(siteUrl) : null;
            const manualAlias = binding.alias_name?.trim() || null;
            const resetDisplayName = manualAlias ?? validated?.hostname ?? null;
            const nextVersion =
              (typeof currentCfg.profile_version === "number" && Number.isFinite(currentCfg.profile_version)
                ? Math.trunc(currentCfg.profile_version)
                : 1) + 1;
            const initialProfile = {
              site_url: validated?.normalizedEntryUrl ?? siteUrl,
              site_name: manualAlias,
              allowed_hosts: validated
                ? Array.from(new Set([validated.hostname, validated.registrableDomain]))
                : Array.isArray(currentCfg.allowed_hosts)
                  ? currentCfg.allowed_hosts
                  : [],
              encoding: "utf-8",
              strategy: ["rss", "list", "daily_archive"],
              channels: [],
              detail: {},
              profile_version: nextVersion,
              profile_status: "pending",
              skill: null,
              skill_version: null,
              skill_origin: null,
            };
            await client.query(
              `UPDATE source_provider_bindings
               SET status = 'active',
                   last_success_at = NULL,
                   last_sync_created = NULL,
                   last_error_at = NULL,
                   last_error = NULL,
                   sync_active_at = NULL,
                   provider_config = $2::jsonb,
                   updated_at = now()
               WHERE id = $1`,
              [binding.binding_id, JSON.stringify(initialProfile)],
            );
            if (resetDisplayName && binding.platform === "web_site") {
              await client.query(
                `UPDATE sources
                 SET name = $2, updated_at = now()
                 WHERE id = $1 AND platform = 'web_site'`,
                [id, resetDisplayName],
              );
              effectiveName = resetDisplayName;
            }
            resetProfile = true;
          } else if (binding.provider === "mp2rss") {
            await client.query(
              `UPDATE source_provider_bindings
               SET status = 'active',
                   last_success_at = NULL,
                   last_sync_created = NULL,
                   last_error_at = NULL,
                   last_error = NULL,
                   sync_active_at = NULL,
                   provider_config = provider_config - 'mp_last_article_at' - 'sync_started_at',
                   updated_at = now()
               WHERE id = $1`,
              [binding.binding_id],
            );
          } else {
            await client.query(
              `UPDATE source_provider_bindings
               SET status = 'active',
                   last_success_at = NULL,
                   last_sync_created = NULL,
                   last_error_at = NULL,
                   last_error = NULL,
                   sync_active_at = NULL,
                   updated_at = now()
               WHERE id = $1`,
              [binding.binding_id],
            );
          }
        }
      }

      return {
        reset: true as const,
        id,
        name: effectiveName,
        cleared_documents: clearedDocuments,
        reset_sync_state: !sharedWithOtherTenants,
        reset_profile: resetProfile,
        shared_with_other_tenants: sharedWithOtherTenants,
      };
    });
  }

  async batchResetSources(
    tenantId: string,
    dto: BatchResetSourcesDto,
    actorUserId?: string,
  ) {
    const uniqueIds = Array.from(
      new Set(dto.ids.map((item) => item.trim()).filter(Boolean)),
    );
    if (!uniqueIds.length) {
      throw new BadRequestException("请至少选择一个订阅源");
    }

    const results: Array<
      | {
          id: string;
          ok: true;
          name: string;
          cleared_documents: number;
          reset_sync_state: boolean;
          reset_profile: boolean;
          shared_with_other_tenants: boolean;
        }
      | {
          id: string;
          ok: false;
          error: string;
        }
    > = [];

    let succeeded = 0;
    let failed = 0;
    let clearedDocuments = 0;
    let resetProfileCount = 0;

    for (const id of uniqueIds) {
      try {
        const res = await this.resetSource(
          tenantId,
          id,
          { resetProfile: Boolean(dto.resetProfile) },
          actorUserId,
        );
        succeeded += 1;
        clearedDocuments += res.cleared_documents;
        if (res.reset_profile) resetProfileCount += 1;
        results.push({
          id,
          ok: true,
          name: res.name,
          cleared_documents: res.cleared_documents,
          reset_sync_state: res.reset_sync_state,
          reset_profile: res.reset_profile,
          shared_with_other_tenants: res.shared_with_other_tenants,
        });
      } catch (error) {
        failed += 1;
        results.push({
          id,
          ok: false,
          error: error instanceof Error ? error.message : "清空失败",
        });
      }
    }

    return {
      total: uniqueIds.length,
      succeeded,
      failed,
      cleared_documents: clearedDocuments,
      reset_profile_count: resetProfileCount,
      results,
    };
  }

  async batchDeleteSources(
    tenantId: string,
    dto: BatchDeleteSourcesDto,
  ) {
    const uniqueIds = Array.from(
      new Set(dto.ids.map((item) => item.trim()).filter(Boolean)),
    );
    if (!uniqueIds.length) {
      throw new BadRequestException("请至少选择一个订阅源");
    }

    const results: Array<
      | {
          id: string;
          ok: true;
          name: string;
          deleted_documents: number;
          provider_deleted: boolean | null;
        }
      | {
          id: string;
          ok: false;
          error: string;
        }
    > = [];

    let succeeded = 0;
    let failed = 0;
    let deletedDocuments = 0;
    let providerDeletedCount = 0;

    for (const id of uniqueIds) {
      try {
        const res = await this.deleteSource(tenantId, id);
        succeeded += 1;
        deletedDocuments += res.deleted_documents;
        if (res.provider_deleted) providerDeletedCount += 1;
        results.push({
          id,
          ok: true,
          name: res.name,
          deleted_documents: res.deleted_documents,
          provider_deleted: res.provider_deleted,
        });
      } catch (error) {
        failed += 1;
        results.push({
          id,
          ok: false,
          error: error instanceof Error ? error.message : "删除失败",
        });
      }
    }

    return {
      total: uniqueIds.length,
      succeeded,
      failed,
      deleted_documents: deletedDocuments,
      provider_deleted_count: providerDeletedCount,
      results,
    };
  }

  private async assertGroupBelongsToTenant(tenantId: string, groupId: string) {
    const res = await this.db.query<{ id: string }>(
      "SELECT id FROM source_groups WHERE id = $1 AND tenant_id = $2",
      [groupId, tenantId],
    );
    if (!res.rowCount) {
      throw new BadRequestException("所选分组不存在或不属于当前工作空间");
    }
  }

  private async upsertMp2RssSubscription(
    client: PoolClient,
    subscription: Mp2RssSubscription,
    options: {
      pollIntervalSec: number;
      priority: number;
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
      const { binding_id: bindingId, source_id: sourceId } = existingBinding.rows[0];
      const updatedSource = await client.query(
        `UPDATE sources
         SET name=$2,
             enabled=TRUE,
             updated_at=now()
         WHERE id=$1
         RETURNING *`,
        [sourceId, subscription.mpName],
      );
      await client.query(
        `UPDATE source_provider_bindings
         SET enabled=true,
             provider_config=provider_config || $2::jsonb,
             status=CASE WHEN status='degraded' THEN 'active' ELSE status END,
             updated_at=now()
         WHERE id=$1`,
        [bindingId, configPatch],
      );
      return {
        action: "updated" as const,
        source: updatedSource.rows[0] as Record<string, unknown>,
        bindingId,
      };
    }

    const existingManualSource = await client.query<{ id: string }>(
      `SELECT s.id
       FROM sources s
       WHERE s.platform='wechat_mp'
         AND lower(s.name)=lower($1)
         AND NOT EXISTS (
           SELECT 1 FROM source_provider_bindings b
           WHERE b.source_id=s.id AND b.provider='mp2rss'
         )
       ORDER BY s.created_at ASC
       LIMIT 1
       FOR UPDATE`,
      [subscription.mpName],
    );

    if (existingManualSource.rowCount) {
      const sourceId = existingManualSource.rows[0].id;
      const bindingId = createId("bnd");
      const updatedSource = await client.query(
        `UPDATE sources
         SET name=$2,
             enabled=true,
             poll_interval_sec=$3,
             next_poll_at=LEAST(next_poll_at, now()),
             updated_at=now()
         WHERE id=$1
         RETURNING *`,
        [sourceId, subscription.mpName, options.pollIntervalSec],
      );
      await client.query(
        `INSERT INTO source_provider_bindings(
           id, source_id, provider, provider_source_id, priority, enabled, status, provider_config
         ) VALUES($1,$2,'mp2rss',$3,100,true,'active',$4::jsonb)`,
        [bindingId, sourceId, providerSourceId, configPatch],
      );
      await client.query(
        `INSERT INTO ingestion_cursors(binding_id, cursor_type, cursor_value)
         VALUES($1,'mp2rss_page','{}'::jsonb)
         ON CONFLICT(binding_id) DO NOTHING`,
        [bindingId],
      );
      return {
        action: "linked" as const,
        source: updatedSource.rows[0] as Record<string, unknown>,
        bindingId,
      };
    }

    const sourceId = createId("src");
    const bindingId = createId("bnd");
    const insertedSource = await client.query(
      `INSERT INTO sources(
         id, platform, name, canonical_key, enabled, priority, poll_interval_sec, next_poll_at
       ) VALUES($1,'wechat_mp',$2,$3,true,$4,$5,now())
       RETURNING *`,
      [
        sourceId,
        subscription.mpName,
        `mp2rss:${providerSourceId}`,
        options.priority,
        options.pollIntervalSec,
      ],
    );
    await client.query(
      `INSERT INTO source_provider_bindings(
         id, source_id, provider, provider_source_id, priority, enabled, status, provider_config
       ) VALUES($1,$2,'mp2rss',$3,100,true,'active',$4::jsonb)`,
      [bindingId, sourceId, providerSourceId, configPatch],
    );
    await client.query(
      `INSERT INTO ingestion_cursors(binding_id, cursor_type, cursor_value)
       VALUES($1,'mp2rss_page','{}'::jsonb)`,
      [bindingId],
    );
    return {
      action: "created" as const,
      source: insertedSource.rows[0] as Record<string, unknown>,
      bindingId,
    };
  }
}
