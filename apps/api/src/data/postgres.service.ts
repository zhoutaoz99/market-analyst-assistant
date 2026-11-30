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

  private async migrate() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS source_groups (
        id VARCHAR(40) PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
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
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ux_documents_canonical_url ON documents(canonical_url);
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
          CHECK (report_type IN ('daily', 'weekly', 'monthly')),
        group_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Shanghai',
        send_time VARCHAR(5) NOT NULL DEFAULT '18:00',
        week_day INTEGER NOT NULL DEFAULT 5 CHECK (week_day BETWEEN 1 AND 7),
        month_day INTEGER NOT NULL DEFAULT 31 CONSTRAINT report_schedules_month_day_check
          CHECK (month_day BETWEEN 1 AND 31),
        channels JSONB NOT NULL DEFAULT '["email"]'::jsonb,
        recipients JSONB NOT NULL DEFAULT '[]'::jsonb,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        last_run_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      ALTER TABLE report_schedules ADD COLUMN IF NOT EXISTS month_day INTEGER NOT NULL DEFAULT 31;
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS report_schedules_report_type_check;
      ALTER TABLE report_schedules ADD CONSTRAINT report_schedules_report_type_check
        CHECK (report_type IN ('daily', 'weekly', 'monthly'));
      ALTER TABLE report_schedules DROP CONSTRAINT IF EXISTS report_schedules_month_day_check;
      ALTER TABLE report_schedules ADD CONSTRAINT report_schedules_month_day_check
        CHECK (month_day BETWEEN 1 AND 31);

      CREATE TABLE IF NOT EXISTS reports (
        id VARCHAR(40) PRIMARY KEY,
        schedule_id VARCHAR(40) REFERENCES report_schedules(id) ON DELETE SET NULL,
        report_type VARCHAR(16) NOT NULL,
        period_key TEXT NOT NULL,
        title TEXT NOT NULL,
        content_markdown TEXT NOT NULL DEFAULT '',
        source_count INTEGER NOT NULL DEFAULT 0,
        document_count INTEGER NOT NULL DEFAULT 0,
        status VARCHAR(24) NOT NULL DEFAULT 'generated',
        model TEXT,
        error TEXT,
        generated_at TIMESTAMPTZ,
        sent_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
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

      CREATE TABLE IF NOT EXISTS auth_audit_logs (
        id VARCHAR(40) PRIMARY KEY,
        event_type VARCHAR(64) NOT NULL,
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
    `);
    this.logger.log("PostgreSQL schema is ready");
  }
}
