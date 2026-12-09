import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

@Injectable()
export class PostgresService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PostgresService.name);
  private readonly pool = new Pool({
    connectionString:
      process.env.DATABASE_URL ??
      "postgresql://postgres:postgres@localhost:5432/market_intelligence",
    max: Number(process.env.POSTGRES_POOL_SIZE ?? 10),
  });

  async onModuleInit() {
    await this.migrate();
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  query<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, params);
  }

  async transaction<T>(callback: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await callback(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Acquires a PostgreSQL session-level advisory lock without holding an open
   * database transaction during external network I/O (e.g., OAuth token refresh).
   */
  async withAdvisoryLock<T>(lockKey: string, callback: () => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let locked = false;
    try {
      await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [lockKey]);
      locked = true;
      return await callback();
    } finally {
      if (locked) {
        await client
          .query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [lockKey])
          .catch(() => undefined);
      }
      client.release();
    }
  }

  private async migrate() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS source_groups (
        id VARCHAR(40) PRIMARY KEY,
        tenant_id VARCHAR(40),
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        color VARCHAR(16) NOT NULL DEFAULT '#16a085',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS sources (
        id VARCHAR(40) PRIMARY KEY,
        group_id VARCHAR(40) REFERENCES source_groups(id) ON DELETE SET NULL,
        platform VARCHAR(32) NOT NULL DEFAULT 'wechat_mp',
        name TEXT NOT NULL,
        canonical_key TEXT,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        priority INTEGER NOT NULL DEFAULT 100,
        poll_interval_sec INTEGER NOT NULL DEFAULT 1800,
        next_poll_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_document_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ux_sources_canonical_key
        ON sources(canonical_key) WHERE canonical_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS ix_sources_due ON sources(enabled, next_poll_at);
      ALTER TABLE sources ALTER COLUMN poll_interval_sec SET DEFAULT 1800;

      CREATE TABLE IF NOT EXISTS source_provider_bindings (
        id VARCHAR(40) PRIMARY KEY,
        source_id VARCHAR(40) NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        provider VARCHAR(32) NOT NULL,
        provider_source_id TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 100,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        status VARCHAR(32) NOT NULL DEFAULT 'active',
        provider_config JSONB NOT NULL DEFAULT '{}'::jsonb,
        last_success_at TIMESTAMPTZ,
        last_sync_created INTEGER,
        last_error_at TIMESTAMPTZ,
        last_error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE(provider, provider_source_id)
      );

      CREATE TABLE IF NOT EXISTS documents (
        id VARCHAR(40) PRIMARY KEY,
        source_id VARCHAR(40) NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        document_type VARCHAR(32) NOT NULL DEFAULT 'article',
        platform VARCHAR(32) NOT NULL DEFAULT 'wechat_mp',
        title TEXT NOT NULL,
        author TEXT,
        canonical_url TEXT NOT NULL,
        published_at TIMESTAMPTZ,
        first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        content_html TEXT,
        content_markdown TEXT,
        content_hash VARCHAR(80),
        content_version INTEGER NOT NULL DEFAULT 1,
        summary TEXT,
        summary_status VARCHAR(24) NOT NULL DEFAULT 'pending',
        summary_model TEXT,
        summary_generated_at TIMESTAMPTZ,
        summary_content_version INTEGER,
        summary_error TEXT,
        language VARCHAR(16) DEFAULT 'zh-CN',
        status VARCHAR(32) NOT NULL DEFAULT 'ready',
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        owner_tenant_id VARCHAR(40),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_documents_source_published ON documents(source_id, published_at DESC);
      CREATE INDEX IF NOT EXISTS ix_documents_published ON documents(published_at DESC);

      CREATE TABLE IF NOT EXISTS document_tombstones (
        canonical_url TEXT PRIMARY KEY,
        source_id VARCHAR(40) NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        deleted_document_id VARCHAR(40) NOT NULL,
        deleted_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_document_tombstones_source ON document_tombstones(source_id);

      ALTER TABLE documents ADD COLUMN IF NOT EXISTS content_html TEXT;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS summary TEXT;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS summary_status VARCHAR(24) NOT NULL DEFAULT 'pending';
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS summary_model TEXT;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS summary_generated_at TIMESTAMPTZ;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS summary_content_version INTEGER;
      ALTER TABLE documents ADD COLUMN IF NOT EXISTS summary_error TEXT;
      DO $migration$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='documents' AND column_name='content_text'
        ) THEN
          EXECUTE 'UPDATE documents SET content_markdown=COALESCE(NULLIF(content_markdown, ''''), content_text)';
          EXECUTE 'ALTER TABLE documents DROP COLUMN content_text';
        END IF;
      END
      $migration$;
      UPDATE documents
      SET content_markdown = regexp_replace(
        regexp_replace(content_markdown, E'!\\[[^]]*\\]\\([^)]*\\)', '', 'g'),
        E'!\\[[^]]*\\]\\[[^]]*\\]', '', 'g'
      )
      WHERE content_markdown LIKE '%![%';

      CREATE TABLE IF NOT EXISTS provider_receipts (
        id VARCHAR(40) PRIMARY KEY,
        document_id VARCHAR(40) REFERENCES documents(id) ON DELETE SET NULL,
        binding_id VARCHAR(40) NOT NULL REFERENCES source_provider_bindings(id) ON DELETE CASCADE,
        provider VARCHAR(32) NOT NULL,
        provider_item_id TEXT,
        fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        raw_payload_hash VARCHAR(80),
        raw_payload_json JSONB,
        UNIQUE(binding_id, provider_item_id)
      );

      CREATE TABLE IF NOT EXISTS ingestion_cursors (
        binding_id VARCHAR(40) PRIMARY KEY REFERENCES source_provider_bindings(id) ON DELETE CASCADE,
        cursor_type VARCHAR(32),
        cursor_value JSONB,
        last_seen_published_at TIMESTAMPTZ,
        last_successful_poll_at TIMESTAMPTZ,
        last_error_at TIMESTAMPTZ,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      DELETE FROM source_provider_bindings WHERE provider = 'rss';
      DELETE FROM sources s
      WHERE s.canonical_key LIKE 'rss_feed:%'
        AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.source_id = s.id);

      CREATE TABLE IF NOT EXISTS outbox_events (
        id VARCHAR(40) PRIMARY KEY,
        event_type VARCHAR(64) NOT NULL,
        aggregate_id VARCHAR(40) NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        delivered_at TIMESTAMPTZ,
        attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS ix_outbox_pending ON outbox_events(created_at) WHERE delivered_at IS NULL;

      CREATE TABLE IF NOT EXISTS app_settings (
        key VARCHAR(64) PRIMARY KEY,
        value JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS report_schedules (
        id VARCHAR(40) PRIMARY KEY,
        name TEXT NOT NULL,
        report_type VARCHAR(16) NOT NULL CONSTRAINT report_schedules_report_type_check
          CHECK (report_type IN ('daily', 'weekly', 'monthly', 'quarterly', 'yearly')),
        group_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Shanghai',
        send_time VARCHAR(5) NOT NULL DEFAULT '09:00',
        week_day INTEGER NOT NULL DEFAULT 5 CHECK (week_day BETWEEN 1 AND 7),
        month_day INTEGER NOT NULL DEFAULT 31 CONSTRAINT report_schedules_month_day_check
          CHECK (month_day BETWEEN 1 AND 31),
        quarter_month INTEGER NOT NULL DEFAULT 3 CONSTRAINT report_schedules_quarter_month_check
          CHECK (quarter_month BETWEEN 1 AND 3),
        year_month INTEGER NOT NULL DEFAULT 12 CONSTRAINT report_schedules_year_month_check
          CHECK (year_month BETWEEN 1 AND 12),
        period_scope VARCHAR(16) NOT NULL DEFAULT 'current' CONSTRAINT report_schedules_period_scope_check
          CHECK (period_scope IN ('current', 'previous')),
        channels JSONB NOT NULL DEFAULT '["email"]'::jsonb,
        recipients JSONB NOT NULL DEFAULT '[]'::jsonb,
        prompt_id VARCHAR(64),
        system_prompt TEXT,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        last_run_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS month_day INTEGER NOT NULL DEFAULT 31;
      ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS quarter_month INTEGER NOT NULL DEFAULT 3;
      ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS year_month INTEGER NOT NULL DEFAULT 12;
      ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS period_scope VARCHAR(16);
      UPDATE report_schedules
      SET period_scope = CASE
        WHEN report_type = 'daily'
          AND split_part(send_time, ':', 1) ~ '^\d{1,2}$'
          AND split_part(send_time, ':', 1)::int < 12 THEN 'previous'
        WHEN report_type = 'weekly' AND week_day = 1 THEN 'previous'
        WHEN report_type = 'monthly' AND month_day = 1 THEN 'previous'
        WHEN report_type = 'quarterly' AND quarter_month = 1 AND month_day = 1 THEN 'previous'
        WHEN report_type = 'yearly' AND year_month = 1 AND month_day = 1 THEN 'previous'
        ELSE 'current'
      END
      WHERE period_scope IS NULL;
      ALTER TABLE report_schedules ALTER COLUMN period_scope SET DEFAULT 'current';
      ALTER TABLE report_schedules ALTER COLUMN period_scope SET NOT NULL;
      ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS prompt_id VARCHAR(64);
      ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS system_prompt TEXT;
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS report_schedules_report_type_check;
      ALTER TABLE report_schedules ADD CONSTRAINT report_schedules_report_type_check
        CHECK (report_type IN ('daily', 'weekly', 'monthly', 'quarterly', 'yearly'));
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS report_schedules_month_day_check;
      ALTER TABLE report_schedules ADD CONSTRAINT report_schedules_month_day_check
        CHECK (month_day BETWEEN 1 AND 31);
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS report_schedules_quarter_month_check;
      ALTER TABLE report_schedules ADD CONSTRAINT report_schedules_quarter_month_check
        CHECK (quarter_month BETWEEN 1 AND 3);
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS report_schedules_year_month_check;
      ALTER TABLE report_schedules ADD CONSTRAINT report_schedules_year_month_check
        CHECK (year_month BETWEEN 1 AND 12);
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS report_schedules_period_scope_check;
      ALTER TABLE report_schedules ADD CONSTRAINT report_schedules_period_scope_check
        CHECK (period_scope IN ('current', 'previous'));

      CREATE TABLE IF NOT EXISTS reports (
        id VARCHAR(40) PRIMARY KEY,
        schedule_id VARCHAR(40) REFERENCES report_schedules(id) ON DELETE SET NULL,
        report_type VARCHAR(16) NOT NULL,
        period_key TEXT NOT NULL,
        title TEXT NOT NULL,
        summary_markdown TEXT,
        content_markdown TEXT NOT NULL DEFAULT '',
        source_count INTEGER NOT NULL DEFAULT 0,
        document_count INTEGER NOT NULL DEFAULT 0,
        status VARCHAR(24) NOT NULL DEFAULT 'generated',
        model TEXT,
        error TEXT,
        prompt_id VARCHAR(64),
        prompt_name TEXT,
        system_prompt TEXT,
        generated_at TIMESTAMPTZ,
        sent_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      ALTER TABLE reports ADD COLUMN IF NOT EXISTS summary_markdown TEXT;
      ALTER TABLE reports ADD COLUMN IF NOT EXISTS prompt_id VARCHAR(64);
      ALTER TABLE reports ADD COLUMN IF NOT EXISTS prompt_name TEXT;
      ALTER TABLE reports ADD COLUMN IF NOT EXISTS system_prompt TEXT;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_reports_schedule_period
        ON reports(schedule_id, period_key) WHERE schedule_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS ix_reports_created ON reports(created_at DESC);

      CREATE TABLE IF NOT EXISTS report_deliveries (
        id VARCHAR(40) PRIMARY KEY,
        report_id VARCHAR(40) NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
        channel VARCHAR(24) NOT NULL,
        recipient TEXT,
        status VARCHAR(24) NOT NULL,
        error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        delivered_at TIMESTAMPTZ
      );

      CREATE TABLE IF NOT EXISTS report_versions (
        id VARCHAR(40) PRIMARY KEY,
        report_id VARCHAR(40) NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        title TEXT NOT NULL,
        content_markdown TEXT NOT NULL,
        edit_source VARCHAR(24) NOT NULL DEFAULT 'manual',
        edit_instruction TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE(report_id, version)
      );
      CREATE INDEX IF NOT EXISTS ix_report_versions_report
        ON report_versions(report_id, version DESC);

      CREATE TABLE IF NOT EXISTS agent_conversations (
        id VARCHAR(40) PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '新对话',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_agent_conversations_updated
        ON agent_conversations(updated_at DESC);

      CREATE TABLE IF NOT EXISTS agent_messages (
        id VARCHAR(40) PRIMARY KEY,
        message_order BIGSERIAL UNIQUE,
        conversation_id VARCHAR(40) NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
        role VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
        content TEXT NOT NULL DEFAULT '',
        tool_name VARCHAR(64),
        tool_call_id VARCHAR(128),
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      ALTER TABLE agent_messages ADD COLUMN IF NOT EXISTS message_order BIGSERIAL;
      CREATE INDEX IF NOT EXISTS ix_agent_messages_conversation
        ON agent_messages(conversation_id, message_order);

      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(40) PRIMARY KEY,
        username VARCHAR(64) NOT NULL UNIQUE,
        employee_no VARCHAR(64),
        display_name TEXT NOT NULL,
        email TEXT,
        department TEXT,
        department_id TEXT,
        leader TEXT,
        role VARCHAR(16) NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
        disabled BOOLEAN NOT NULL DEFAULT FALSE,
        password_hash TEXT,
        oidc_sub TEXT,
        auth_source VARCHAR(16) NOT NULL DEFAULT 'local',
        last_login_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ux_users_employee_no
        ON users(employee_no) WHERE employee_no IS NOT NULL;
      CREATE INDEX IF NOT EXISTS ix_users_role_disabled ON users(role, disabled);

      CREATE TABLE IF NOT EXISTS user_sessions (
        id VARCHAR(40) PRIMARY KEY,
        token_hash VARCHAR(64) NOT NULL UNIQUE,
        user_id VARCHAR(40) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        auth_method VARCHAR(24) NOT NULL DEFAULT 'local',
        employee_no VARCHAR(64),
        oidc_sub TEXT,
        oidc_sid TEXT,
        id_token_enc TEXT,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        ip_address TEXT,
        user_agent TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_user_sessions_user ON user_sessions(user_id, revoked_at);
      CREATE INDEX IF NOT EXISTS ix_user_sessions_expires ON user_sessions(expires_at);

      CREATE TABLE IF NOT EXISTS oidc_auth_states (
        state_hash VARCHAR(64) PRIMARY KEY,
        nonce TEXT NOT NULL,
        code_verifier_enc TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        return_to TEXT NOT NULL DEFAULT '/dashboard',
        browser_nonce_hash VARCHAR(64) NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_oidc_auth_states_expires ON oidc_auth_states(expires_at);

      CREATE TABLE IF NOT EXISTS microsoft_mail_oauth_states (
        state_hash VARCHAR(64) PRIMARY KEY,
        actor_user_id VARCHAR(40) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expected_email TEXT NOT NULL DEFAULT '',
        code_verifier_enc TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        browser_nonce_hash VARCHAR(64) NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_ms_mail_oauth_states_expires
        ON microsoft_mail_oauth_states(expires_at);

      CREATE TABLE IF NOT EXISTS auth_audit_logs (
        id VARCHAR(40) PRIMARY KEY,
        event_type VARCHAR(64) NOT NULL,
        tenant_id VARCHAR(40),
        user_id VARCHAR(40),
        employee_no VARCHAR(64),
        oidc_sub TEXT,
        actor_user_id VARCHAR(40),
        ip_address TEXT,
        user_agent TEXT,
        detail JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_auth_audit_logs_created ON auth_audit_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS ix_auth_audit_logs_event ON auth_audit_logs(event_type, created_at DESC);

      -- ================= MULTI-TENANT SCHEMA =================
      CREATE TABLE IF NOT EXISTS tenants (
        id VARCHAR(40) PRIMARY KEY,
        name TEXT NOT NULL,
        slug VARCHAR(64) UNIQUE,
        type VARCHAR(16) NOT NULL DEFAULT 'team' CHECK (type IN ('personal', 'team')),
        owner_user_id VARCHAR(40) NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        disabled BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_tenants_owner ON tenants(owner_user_id);

      CREATE TABLE IF NOT EXISTS tenant_members (
        id VARCHAR(40) PRIMARY KEY,
        tenant_id VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        user_id VARCHAR(40) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role VARCHAR(16) NOT NULL DEFAULT 'viewer'
          CHECK (role IN ('owner', 'admin', 'editor', 'viewer')),
        custom_permissions JSONB,
        status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        invited_by_user_id VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE(tenant_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS ix_tenant_members_user ON tenant_members(user_id, status);
      CREATE INDEX IF NOT EXISTS ix_tenant_members_tenant ON tenant_members(tenant_id, role);

      CREATE TABLE IF NOT EXISTS tenant_invitations (
        id VARCHAR(40) PRIMARY KEY,
        tenant_id VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        invite_type VARCHAR(16) NOT NULL CHECK (invite_type IN ('link', 'employee_no')),
        token_hash VARCHAR(64) UNIQUE,
        target_employee_no VARCHAR(64),
        role VARCHAR(16) NOT NULL DEFAULT 'viewer'
          CHECK (role IN ('admin', 'editor', 'viewer')),
        custom_permissions JSONB,
        max_uses INTEGER NOT NULL DEFAULT 1,
        used_count INTEGER NOT NULL DEFAULT 0,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        created_by_user_id VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_tenant_invitations_tenant ON tenant_invitations(tenant_id, expires_at);
      CREATE INDEX IF NOT EXISTS ix_tenant_invitations_emp
        ON tenant_invitations(target_employee_no) WHERE target_employee_no IS NOT NULL;

      CREATE TABLE IF NOT EXISTS tenant_sources (
        id VARCHAR(40) PRIMARY KEY,
        tenant_id VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        source_id VARCHAR(40) NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        group_id VARCHAR(40) REFERENCES source_groups(id) ON DELETE SET NULL,
        alias_name TEXT,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        priority INTEGER NOT NULL DEFAULT 100,
        created_by_user_id VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE(tenant_id, source_id)
      );
      CREATE INDEX IF NOT EXISTS ix_tenant_sources_tenant_group ON tenant_sources(tenant_id, group_id);
      CREATE INDEX IF NOT EXISTS ix_tenant_sources_source ON tenant_sources(source_id);

      CREATE TABLE IF NOT EXISTS tenant_document_exclusions (
        tenant_id VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        document_id VARCHAR(40) NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        excluded_by_user_id VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
        excluded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (tenant_id, document_id)
      );

      CREATE TABLE IF NOT EXISTS tenant_settings (
        tenant_id VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        key VARCHAR(64) NOT NULL CONSTRAINT tenant_settings_key_check
          CHECK (key IN ('delivery', 'report_prompts')),
        value JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_by_user_id VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (tenant_id, key)
      );
      DO $tenant_settings_key_migration$
      DECLARE
        v_con RECORD;
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conrelid = 'tenant_settings'::regclass
            AND conname = 'tenant_settings_key_check'
            AND pg_get_constraintdef(oid) LIKE '%report_prompts%'
        ) THEN
          FOR v_con IN
            SELECT conname
            FROM pg_constraint
            WHERE conrelid = 'tenant_settings'::regclass
              AND contype = 'c'
              AND pg_get_constraintdef(oid) LIKE '%key%'
          LOOP
            EXECUTE format('ALTER TABLE tenant_settings DROP CONSTRAINT IF EXISTS %I', v_con.conname);
          END LOOP;
          ALTER TABLE tenant_settings ADD CONSTRAINT tenant_settings_key_check
            CHECK (key IN ('delivery', 'report_prompts'));
        END IF;
      END
      $tenant_settings_key_migration$;

      -- Incremental multi-tenant columns on legacy tables
      ALTER TABLE users ADD COLUMN IF NOT EXISTS is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS default_tenant_id VARCHAR(40) REFERENCES tenants(id) ON DELETE SET NULL;

      ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS active_tenant_id VARCHAR(40) REFERENCES tenants(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS ix_user_sessions_tenant ON user_sessions(active_tenant_id);

      ALTER TABLE source_groups ADD COLUMN IF NOT EXISTS tenant_id VARCHAR(40) REFERENCES tenants(id) ON DELETE CASCADE;
      ALTER TABLE source_groups DROP CONSTRAINT IF EXISTS source_groups_name_key;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_source_groups_tenant_name
        ON source_groups(tenant_id, name) WHERE tenant_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS ix_source_groups_tenant ON source_groups(tenant_id);

      ALTER TABLE documents ADD COLUMN IF NOT EXISTS owner_tenant_id VARCHAR(40) REFERENCES tenants(id) ON DELETE CASCADE;
      DROP INDEX IF EXISTS ux_documents_canonical_url;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_documents_shared_canonical_url
        ON documents(canonical_url) WHERE owner_tenant_id IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_documents_tenant_canonical_url
        ON documents(owner_tenant_id, canonical_url) WHERE owner_tenant_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS ix_documents_owner_tenant
        ON documents(owner_tenant_id) WHERE owner_tenant_id IS NOT NULL;

      ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS tenant_id VARCHAR(40) REFERENCES tenants(id) ON DELETE CASCADE;
      ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS ix_report_schedules_tenant ON report_schedules(tenant_id, enabled);

      ALTER TABLE reports ADD COLUMN IF NOT EXISTS tenant_id VARCHAR(40) REFERENCES tenants(id) ON DELETE CASCADE;
      ALTER TABLE reports ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS ix_reports_tenant_created ON reports(tenant_id, created_at DESC);

      ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS tenant_id VARCHAR(40) REFERENCES tenants(id) ON DELETE CASCADE;
      ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS user_id VARCHAR(40) REFERENCES users(id) ON DELETE CASCADE;
      CREATE INDEX IF NOT EXISTS ix_agent_conversations_tenant_user
        ON agent_conversations(tenant_id, user_id, updated_at DESC);

      ALTER TABLE auth_audit_logs ADD COLUMN IF NOT EXISTS tenant_id VARCHAR(40);
      CREATE INDEX IF NOT EXISTS ix_auth_audit_logs_tenant ON auth_audit_logs(tenant_id, created_at DESC);

      -- Idempotent backfill migration for existing single-tenant databases
      DO $mt_migration$
      DECLARE
        v_owner_id VARCHAR(40);
        v_has_tenants BOOLEAN;
        v_has_users BOOLEAN;
      BEGIN
        -- Sync platform admin flag once from legacy admin role
        IF NOT EXISTS (SELECT 1 FROM users WHERE is_platform_admin = TRUE) THEN
          UPDATE users SET is_platform_admin = TRUE WHERE role = 'admin';
        END IF;

        SELECT EXISTS (SELECT 1 FROM tenants) INTO v_has_tenants;
        SELECT EXISTS (SELECT 1 FROM users) INTO v_has_users;

        IF NOT v_has_tenants AND v_has_users THEN
          SELECT id INTO v_owner_id
          FROM users
          ORDER BY CASE WHEN is_platform_admin THEN 0 ELSE 1 END, created_at ASC
          LIMIT 1;

          INSERT INTO tenants (id, name, slug, type, owner_user_id, disabled)
          VALUES ('tnt_default', '默认工作空间', 'default', 'team', v_owner_id, FALSE)
          ON CONFLICT (id) DO NOTHING;

          INSERT INTO tenant_members (id, tenant_id, user_id, role, status)
          SELECT
            'tmb_' || substring(md5('tnt_default:' || u.id) from 1 for 28),
            'tnt_default',
            u.id,
            CASE
              WHEN u.id = v_owner_id THEN 'owner'
              WHEN u.is_platform_admin THEN 'admin'
              ELSE 'editor'
            END,
            'active'
          FROM users u
          ON CONFLICT (tenant_id, user_id) DO NOTHING;

          UPDATE users
          SET default_tenant_id = 'tnt_default'
          WHERE default_tenant_id IS NULL;

          UPDATE source_groups SET tenant_id = 'tnt_default' WHERE tenant_id IS NULL;
          UPDATE report_schedules SET tenant_id = 'tnt_default' WHERE tenant_id IS NULL;
          UPDATE reports SET tenant_id = 'tnt_default' WHERE tenant_id IS NULL;
          UPDATE agent_conversations
          SET tenant_id = COALESCE(tenant_id, 'tnt_default'),
              user_id = COALESCE(user_id, v_owner_id)
          WHERE tenant_id IS NULL OR user_id IS NULL;

          INSERT INTO tenant_sources (id, tenant_id, source_id, group_id, enabled, priority, created_by_user_id)
          SELECT
            'tsrc_' || substring(md5('tnt_default:' || s.id) from 1 for 27),
            'tnt_default',
            s.id,
            s.group_id,
            s.enabled,
            s.priority,
            v_owner_id
          FROM sources s
          ON CONFLICT (tenant_id, source_id) DO NOTHING;

          INSERT INTO tenant_settings (tenant_id, key, value, updated_by_user_id)
          SELECT 'tnt_default', 'delivery', a.value, v_owner_id
          FROM app_settings a
          WHERE a.key = 'delivery'
          ON CONFLICT (tenant_id, key) DO NOTHING;
        END IF;

        -- Ensure active_tenant_id is populated on existing sessions
        UPDATE user_sessions s
        SET active_tenant_id = COALESCE(
          (SELECT u.default_tenant_id FROM users u WHERE u.id = s.user_id),
          (SELECT tm.tenant_id FROM tenant_members tm
           JOIN tenants t ON t.id = tm.tenant_id
           WHERE tm.user_id = s.user_id AND tm.status = 'active' AND t.disabled = FALSE
           ORDER BY tm.joined_at ASC LIMIT 1)
        )
        WHERE s.active_tenant_id IS NULL;
      END
      $mt_migration$;

      -- Idempotent cleanup & invariant for unique built-in system administrator ('admin' has no employee_no)
      DO $system_admin_binding$
      DECLARE
        v_admin_id VARCHAR(40);
        v_dup_id VARCHAR(40);
        v_dup_has_data BOOLEAN;
      BEGIN
        SELECT id INTO v_admin_id
        FROM users
        WHERE username = 'admin'
        LIMIT 1;

        IF v_admin_id IS NOT NULL THEN
          -- Built-in admin is always a platform admin and does not carry synthetic employee_no='ADMIN'
          UPDATE users
          SET role = 'admin',
              is_platform_admin = TRUE,
              employee_no = CASE WHEN employee_no = 'ADMIN' THEN NULL ELSE employee_no END,
              updated_at = now()
          WHERE id = v_admin_id
            AND (role <> 'admin' OR is_platform_admin = FALSE OR employee_no = 'ADMIN');

          UPDATE user_sessions
          SET employee_no = NULL
          WHERE user_id = v_admin_id
            AND employee_no = 'ADMIN';

          -- Clean up any empty accidental JIT duplicate (e.g. admin_xxxx) that previously claimed 'ADMIN'
          SELECT id INTO v_dup_id
          FROM users
          WHERE employee_no = 'ADMIN'
            AND id <> v_admin_id
            AND auth_source = 'wec_work'
            AND role = 'user'
            AND is_platform_admin = FALSE
          LIMIT 1;

          IF v_dup_id IS NOT NULL THEN
            SELECT (
              EXISTS (SELECT 1 FROM tenants WHERE owner_user_id = v_dup_id AND type = 'team')
              OR EXISTS (SELECT 1 FROM tenant_members tm JOIN tenants t ON t.id = tm.tenant_id WHERE tm.user_id = v_dup_id AND t.type = 'team')
              OR EXISTS (SELECT 1 FROM tenant_sources ts JOIN tenants t ON t.id = ts.tenant_id WHERE t.owner_user_id = v_dup_id)
              OR EXISTS (SELECT 1 FROM reports r JOIN tenants t ON t.id = r.tenant_id WHERE t.owner_user_id = v_dup_id)
              OR EXISTS (SELECT 1 FROM report_schedules rs JOIN tenants t ON t.id = rs.tenant_id WHERE t.owner_user_id = v_dup_id)
              OR EXISTS (SELECT 1 FROM agent_conversations c WHERE c.user_id = v_dup_id OR c.tenant_id IN (SELECT id FROM tenants WHERE owner_user_id = v_dup_id))
            ) INTO v_dup_has_data;

            IF NOT v_dup_has_data THEN
              UPDATE user_sessions SET revoked_at = now() WHERE user_id = v_dup_id AND revoked_at IS NULL;
              DELETE FROM tenants WHERE owner_user_id = v_dup_id AND type = 'personal';
              DELETE FROM users WHERE id = v_dup_id;
            END IF;
          END IF;
        END IF;
      END
      $system_admin_binding$;

      -- ================= MCP SERVICE TOKENS, LEASES & AUDIT =================
      CREATE TABLE IF NOT EXISTS service_tokens (
        id VARCHAR(40) PRIMARY KEY,
        tenant_id VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        token_prefix VARCHAR(24) NOT NULL,
        token_hash VARCHAR(64) NOT NULL UNIQUE,
        token_ciphertext TEXT,
        scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
        expires_at TIMESTAMPTZ,
        last_used_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        created_by_user_id VARCHAR(40) REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      ALTER TABLE service_tokens ADD COLUMN IF NOT EXISTS token_ciphertext TEXT;
      CREATE INDEX IF NOT EXISTS ix_service_tokens_tenant
        ON service_tokens(tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS ix_service_tokens_active
        ON service_tokens(tenant_id) WHERE revoked_at IS NULL;

      ALTER TABLE source_provider_bindings ADD COLUMN IF NOT EXISTS last_sync_created INTEGER;
      ALTER TABLE source_provider_bindings ADD COLUMN IF NOT EXISTS sync_active_at TIMESTAMPTZ;
      ALTER TABLE sources ADD COLUMN IF NOT EXISTS sync_lease_owner TEXT;
      ALTER TABLE sources ADD COLUMN IF NOT EXISTS sync_lease_started_at TIMESTAMPTZ;
      ALTER TABLE sources ADD COLUMN IF NOT EXISTS sync_lease_until TIMESTAMPTZ;
      ALTER TABLE sources ADD COLUMN IF NOT EXISTS sync_lease_created INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS ix_sources_sync_lease
        ON sources(sync_lease_until) WHERE sync_lease_until IS NOT NULL;

      CREATE TABLE IF NOT EXISTS tenant_document_tombstones (
        tenant_id VARCHAR(40) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        canonical_url TEXT NOT NULL,
        source_id VARCHAR(40) NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        deleted_document_id VARCHAR(40) NOT NULL,
        deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (tenant_id, canonical_url)
      );
      CREATE INDEX IF NOT EXISTS ix_tenant_document_tombstones_source
        ON tenant_document_tombstones(source_id);

      CREATE TABLE IF NOT EXISTS mcp_call_logs (
        id VARCHAR(40) PRIMARY KEY,
        token_id VARCHAR(40) REFERENCES service_tokens(id) ON DELETE SET NULL,
        tenant_id VARCHAR(40) NOT NULL,
        tool_name VARCHAR(64) NOT NULL,
        source_id VARCHAR(40),
        status VARCHAR(16) NOT NULL,
        error_code VARCHAR(64),
        duration_ms INTEGER NOT NULL,
        request_id TEXT,
        detail JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_mcp_call_logs_tenant
        ON mcp_call_logs(tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS ix_mcp_call_logs_token
        ON mcp_call_logs(token_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS ix_mcp_call_logs_created
        ON mcp_call_logs(created_at);

      -- Backfill web_site display names from discovered provider_config.site_name when still using bare hostname
      UPDATE sources s
      SET name = btrim(b.provider_config->>'site_name'),
          updated_at = now()
      FROM source_provider_bindings b
      WHERE b.source_id = s.id
        AND b.provider = 'mcp'
        AND s.platform = 'web_site'
        AND NULLIF(btrim(b.provider_config->>'site_name'), '') IS NOT NULL
        AND s.name <> btrim(b.provider_config->>'site_name')
        AND lower(s.name) = lower(split_part(regexp_replace(COALESCE(b.provider_config->>'site_url', ''), '^https?://', ''), '/', 1));
    `);
    this.logger.log("PostgreSQL schema is ready");
  }
}
