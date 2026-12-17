export type ViewName =
  | "dashboard"
  | "agent"
  | "sources"
  | "timeline"
  | "articles"
  | "reports"
  | "settings"
  | "members"
  | "users";

export type UserRole = "admin" | "user";
export type AuthSource = "local" | "wec_work";
export type TenantType = "personal" | "team";
export type TenantRole = "owner" | "admin" | "editor" | "viewer";
export type TenantPermission =
  | "dashboard:read"
  | "sources:read"
  | "sources:write"
  | "documents:read"
  | "documents:import"
  | "documents:delete"
  | "reports:read"
  | "reports:write"
  | "reports:send"
  | "schedules:read"
  | "schedules:write"
  | "agent:use"
  | "members:read"
  | "members:manage"
  | "settings:manage"
  | "tokens:manage"
  | "tenant:manage";

export interface PermissionDefinition {
  code: TenantPermission;
  label: string;
  group: string;
  description: string;
}

export interface CustomPermissionsPatch {
  grant?: TenantPermission[];
  revoke?: TenantPermission[];
}

export interface TenantInfo {
  id: string;
  name: string;
  slug: string | null;
  type: TenantType;
  ownerUserId: string;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TenantSummary {
  id: string;
  name: string;
  slug: string | null;
  type: TenantType;
  ownerUserId: string;
  role: TenantRole;
  memberCount?: number;
  createdAt: string;
}

export interface TenantMembership {
  id: string;
  role: TenantRole;
  customPermissions: CustomPermissionsPatch | null;
  status: "active" | "disabled";
  joinedAt: string;
}

export interface TenantMemberItem {
  id: string;
  tenantId: string;
  userId: string;
  username: string;
  displayName: string;
  employeeNo: string | null;
  email: string | null;
  department: string | null;
  userDisabled: boolean;
  role: TenantRole;
  customPermissions: CustomPermissionsPatch | null;
  permissions: TenantPermission[];
  status: "active" | "disabled";
  invitedByName: string | null;
  joinedAt: string;
  updatedAt: string;
}

export interface TenantInvitationItem {
  id: string;
  tenantId: string;
  inviteType: "link" | "employee_no";
  targetEmployeeNo: string | null;
  role: Exclude<TenantRole, "owner">;
  customPermissions: CustomPermissionsPatch | null;
  permissions: TenantPermission[];
  maxUses: number;
  usedCount: number;
  expired: boolean;
  exhausted: boolean;
  active: boolean;
  expiresAt: string;
  createdByName: string | null;
  createdAt: string;
}

export interface TenantDirectoryUser {
  id: string;
  username: string;
  displayName: string;
  employeeNo: string | null;
  department: string | null;
  isMember: boolean;
  memberRole: TenantRole | null;
}

export interface InvitationPreview {
  tenantId: string;
  tenantName: string;
  tenantType: TenantType;
  inviterName: string | null;
  role: Exclude<TenantRole, "owner">;
  permissions: TenantPermission[];
  expiresAt: string;
  alreadyMember: boolean;
  currentRole: TenantRole | null;
}

export interface AuthUser {
  id: string;
  username: string;
  employeeNo: string | null;
  displayName: string;
  email: string | null;
  department: string | null;
  departmentId: string | null;
  leader: string | null;
  role: UserRole;
  isPlatformAdmin: boolean;
  defaultTenantId: string | null;
  disabled: boolean;
  authSource: AuthSource;
  hasPassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
  activeSessionCount?: number;
  personalActiveTokenCount?: number;
  activeTokenCount?: number;
  personalSourceCount?: number;
  sourceCount?: number;
  alertSourceCount?: number;
}

export interface AuthSessionInfo {
  id: string;
  authMethod: AuthSource;
  employeeNo: string | null;
  activeTenantId?: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface AuthMeResponse {
  user: AuthUser;
  session: AuthSessionInfo;
  currentTenant: TenantInfo | null;
  membership: TenantMembership | null;
  permissions: TenantPermission[];
  tenants: TenantSummary[];
  permissionDefinitions: PermissionDefinition[];
  roleDefaults: Record<TenantRole, TenantPermission[]>;
  capabilities: {
    oidcEnabled: boolean;
    localLoginEnabled: boolean;
    canGlobalLogout: boolean;
  };
}

export interface AuthPublicStatus {
  initialized: boolean;
  localLoginEnabled: boolean;
  forceLocalLogin: boolean;
  oidc: {
    enabled: boolean;
    buttonLabel: string;
    autoRedirect: boolean;
    allowJit: boolean;
  };
}

export interface SystemReadiness {
  mp2rssConfigured: boolean;
  mp2rssPollIntervalSec?: number;
  llmConfigured: boolean;
  llmModel: string;
  microsoftMailConfigured?: boolean;
  microsoftMailEmail?: string;
  deliveryConfigured: boolean;
  oidcEnabled: boolean;
}

export interface OidcConfig {
  enabled: boolean;
  issuer: string;
  clientId: string;
  clientSecret: string;
  hasClientSecret?: boolean;
  isPublic: boolean;
  tokenEndpointAuthMethod: "client_secret_basic" | "client_secret_post" | "none";
  redirectUri: string;
  postLogoutRedirectUri: string;
  scopes: string;
  allowJit: boolean;
  requireEmployeeNo: boolean;
  adminEmployeeNos: string[];
  localLoginEnabled: boolean;
  sessionTtlHours: number;
  buttonLabel: string;
  autoRedirect: boolean;
}

export interface AuthAuditLogItem {
  id: string;
  eventType: string;
  userId: string | null;
  userDisplayName: string | null;
  userUsername: string | null;
  employeeNo: string | null;
  oidcSub: string | null;
  actorUserId: string | null;
  actorDisplayName: string | null;
  ipAddress: string | null;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface Group {
  id: string;
  name: string;
  description: string;
  color: string;
  source_count: number;
}

export interface SourceProfileChannel {
  key: string;
  name?: string;
  list_url: string;
  max_pages?: number;
}

export interface SourceProviderProfile {
  site_url?: string | null;
  site_name?: string | null;
  skill?: string | null;
  skill_version?: string | null;
  skill_origin?: "auto" | "manual" | string | null;
  profile_status?: string | null;
  profile_version?: number | null;
  encoding?: string | null;
  strategy?: string[] | null;
  allowed_hosts?: string[] | null;
  rss?: { url: string; item_limit?: number } | null;
  channels?: SourceProfileChannel[] | null;
  daily_archive?: { url_template: string; lookback_days?: number } | null;
  rate_limit?: {
    min_interval_ms?: number;
    max_pages_per_run?: number;
    max_details_per_run?: number;
  } | null;
}

export interface Source {
  id: string;
  name: string;
  platform?: string;
  group_id?: string | null;
  group_name?: string | null;
  group_color?: string | null;
  avatar_url?: string | null;
  site_url?: string | null;
  site_name?: string | null;
  profile_status?: string | null;
  skill?: string | null;
  skill_version?: string | null;
  skill_origin?: string | null;
  provider_config?: SourceProviderProfile | null;
  created_at?: string | null;
  updated_at?: string | null;
  enabled: boolean;
  poll_interval_sec: number;
  provider?: string;
  provider_source_id?: string;
  provider_status: string;
  next_poll_at?: string;
  last_success_at?: string;
  last_sync_created?: number | null;
  last_error_at?: string | null;
  last_error?: string;
  document_count: number;
}

export interface AdminSourceWorkspaceSummary {
  id: string;
  name: string;
  type: "personal" | "team";
  disabled: boolean;
  owner_user_id: string;
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
  member_count: number;
  source_count: number;
  enabled_source_count: number;
  mp2rss_source_count: number;
  mcp_source_count: number;
  alert_source_count: number;
  document_count: number;
}

export interface AdminSourceUserTeamTenant {
  id: string;
  name: string;
  role: TenantRole;
  disabled: boolean;
  source_count: number;
  enabled_source_count: number;
  alert_source_count: number;
  document_count: number;
}

export interface AdminSourceUserTarget {
  id: string;
  username: string;
  display_name: string;
  employee_no: string | null;
  department: string | null;
  email: string | null;
  role: UserRole;
  disabled: boolean;
  personal_tenant: AdminSourceWorkspaceSummary | null;
  team_tenants: AdminSourceUserTeamTenant[];
}

export interface AdminSourceTargetsResponse {
  users: AdminSourceUserTarget[];
  team_tenants: AdminSourceWorkspaceSummary[];
  stats: {
    total_subscriptions: number;
    unique_sources: number;
    enabled_subscriptions: number;
    mp2rss_subscriptions: number;
    mcp_subscriptions: number;
    alert_subscriptions: number;
    total_documents: number;
    users_with_sources: number;
    total_users: number;
    team_tenants_with_sources: number;
    total_team_tenants: number;
  };
}

export interface AdminSourceGroupItem {
  id: string;
  tenant_id: string;
  name: string;
  description: string;
  color: string;
  source_count: number;
  enabled_source_count: number;
}

export interface AdminSourceItem extends Source {
  tenant_source_id: string;
  tenant_id: string;
  tenant_name: string;
  tenant_type: "personal" | "team";
  tenant_disabled: boolean;
  owner_user_id: string;
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
  created_by_user_id: string | null;
  created_by_display_name: string | null;
  created_by_username: string | null;
}

export interface AdminSourcesListResponse {
  items: AdminSourceItem[];
  groups: AdminSourceGroupItem[];
  target_tenant: AdminSourceWorkspaceSummary | null;
  target_user: AdminSourceUserTarget | null;
  personal_tenant_initialized?: boolean;
}

export interface DocumentSummary {
  id: string;
  source_id?: string;
  title: string;
  author?: string;
  source_name: string;
  group_id?: string;
  group_name?: string;
  group_color?: string;
  canonical_url: string;
  published_at?: string;
  first_seen_at: string;
  excerpt?: string;
  summary?: string;
  summary_status: "pending" | "ready" | "failed";
  summary_model?: string;
  summary_generated_at?: string;
  summary_error?: string;
  content_version: number;
}

export interface DocumentDetail extends DocumentSummary {
  content_html?: string;
  content_markdown?: string;
  content_hash?: string;
}

export interface TimelineSource {
  id: string;
  name: string;
  platform: string;
  group_id?: string;
  group_name?: string;
  group_color?: string;
  document_count: number;
}

export type ReportType = "daily" | "weekly" | "monthly" | "quarterly" | "yearly";

export type ReportPeriodScope = "current" | "previous";

export interface ReportDelivery {
  id: string;
  report_id: string;
  channel: string;
  recipient?: string;
  status: string;
  error?: string;
  created_at: string;
  delivered_at?: string;
}

export interface ReportVersion {
  id: string;
  report_id: string;
  version: number;
  title: string;
  content_markdown: string;
  edit_source: "manual" | "agent" | string;
  edit_instruction?: string | null;
  created_at: string;
}

export interface Report {
  id: string;
  title: string;
  report_type: ReportType;
  summary_markdown?: string | null;
  content_markdown: string;
  status: string;
  document_count: number;
  source_count: number;
  model?: string;
  schedule_name?: string | null;
  deliveries?: ReportDelivery[];
  created_at: string;
  updated_at?: string;
  sent_at?: string;
  error?: string;
  prompt_id?: string | null;
  prompt_name?: string | null;
  system_prompt?: string | null;
}

export interface ReportSchedule {
  id: string;
  name: string;
  report_type: ReportType;
  group_ids: string[];
  timezone: string;
  send_time: string;
  week_day: number;
  month_day: number;
  quarter_month?: number;
  year_month?: number;
  period_scope?: ReportPeriodScope;
  channels: string[];
  recipients: string[];
  prompt_id?: string | null;
  system_prompt?: string | null;
  enabled: boolean;
  last_run_at?: string;
}

export type ReportPromptMode = "fulltext" | "template";

export interface ReportPromptTemplateField {
  key: string;
  label: string;
  placeholder?: string;
  defaultValue?: string;
  multiline?: boolean;
  options?: string[];
}

export interface ReportPromptTemplate {
  id: string;
  name: string;
  description: string;
  kind?: ReportPromptMode;
  content: string;
  fields: ReportPromptTemplateField[];
  builtin: boolean;
  updatedAt?: string;
}

export interface ReportPromptEntryConfig {
  mode: ReportPromptMode;
  fulltext: string;
  templateId: string | null;
  templateValues: Record<string, string>;
}

export interface ReportPromptProfile {
  id: string;
  name: string;
  description: string;
  reportType: ReportType;
  groupIds?: string[];
  mode: ReportPromptMode;
  fulltext: string;
  templateId: string | null;
  templateValues: Record<string, string>;
  renderedPrompt: string;
  /** 方案级投递配置：立即生成与主定时计划共用；旧数据缺省时回退到主定时计划 */
  deliveryChannels?: string[];
  deliveryRecipients?: string[];
  /** 方案级统计范围：立即生成与主定时计划共用 */
  periodScope?: ReportPeriodScope;
  createdAt?: string;
  updatedAt?: string;
}

export type ReportRunDeliveryReason = "no_channels" | "missing_send_permission";

export interface ReportRunResult {
  report: Report;
  delivery: {
    requested: boolean;
    channels: string[];
    recipients: string[];
    reason?: ReportRunDeliveryReason;
  };
}

export type ReportPromptConfigsMap = Record<ReportType, ReportPromptEntryConfig>;

export type ReportPromptMap = Record<ReportType, string>;

export interface ReportPromptConfig {
  profiles: ReportPromptProfile[];
  templates: ReportPromptTemplate[];
  defaults: ReportPromptMap;
  prompts: ReportPromptMap;
  effective: ReportPromptMap;
  customized: Record<ReportType, boolean>;
  configs: ReportPromptConfigsMap;
}

export interface DashboardRecentDoc {
  id: string;
  source_id?: string;
  title: string;
  source_name: string;
  group_id?: string;
  group_name?: string;
  group_color?: string;
  published_at?: string;
  first_seen_at?: string;
  summary?: string;
  summary_status?: "pending" | "ready" | "failed";
  summary_model?: string;
}

export interface DashboardData {
  summary: {
    group_count: number;
    source_count: number;
    total_source_count?: number;
    mp2rss_enabled_count?: number;
    mcp_enabled_count?: number;
    document_count: number;
    new_24h: number;
    summary_ready_count?: number;
    provider_alerts: number;
    active_schedule_count?: number;
    reports_this_month?: number;
  };
  recentDocuments: DashboardRecentDoc[];
  alerts: Array<{
    id: string;
    name: string;
    status: string;
    last_error?: string;
    last_error_at?: string;
    last_success_at?: string;
  }>;
  sevenDayActivity: Array<{ day: string; count: number }>;
  groupActivity?: Array<{ id: string; name: string; color: string; count: number }>;
  sevenDayByGroup?: Array<{ day: string; group_id: string; count: number }>;
}

export interface Mp2RssConfig {
  baseUrl: string;
  feedKey: string;
  pollIntervalSec: number;
  hasFeedKey?: boolean;
}

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxDocuments: number;
  hasApiKey?: boolean;
}

export type MicrosoftMailCloud = "global" | "china";

export interface MicrosoftMailConfig {
  enabled: boolean;
  cloud: MicrosoftMailCloud;
  tenantId: string;
  clientId: string;
  clientSecret: string;
  hasClientSecret?: boolean;
  secretExpiresOn: string;
  secretExpired?: boolean;
  redirectUri: string;
  expectedSenderEmail: string;
  saveToSentItems: boolean;
  connected?: boolean;
  connectedEmail?: string;
  connectedDisplayName?: string;
  connectedAt?: string;
  tokenExpiresAt?: string;
  lastRefreshedAt?: string;
  lastError?: string;
  lastErrorAt?: string;
  ready?: boolean;
  scopes?: string;
}

export interface MicrosoftMailSummary {
  enabled: boolean;
  configured: boolean;
  connected: boolean;
  ready: boolean;
  secretExpired: boolean;
  connectedEmail: string;
  connectedDisplayName: string;
  lastError: string;
}

export interface DeliveryConfig {
  webhookUrl: string;
  webhookBearerToken: string;
  wecomBotId: string;
  wecomBotSecret: string;
  wecomDefaultChatId: string;
  wecomSendMode?: "file" | "markdown";
  hasWebhookBearerToken?: boolean;
  hasWecomBotSecret?: boolean;
}

export type ServiceTokenScope =
  | "sources:read"
  | "sources:profile"
  | "sync:claim"
  | "documents:write"
  | "documents:read"
  | "documents:delete";

export interface ServiceTokenItem {
  id: string;
  tenant_id: string;
  name: string;
  token_prefix: string;
  scopes: ServiceTokenScope[];
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  status: "active" | "expired" | "revoked";
  can_copy?: boolean;
  created_by_user_id: string | null;
  created_by_display_name?: string | null;
  created_by_username?: string | null;
  created_by_is_admin?: boolean;
  created_at: string;
}

export interface AdminServiceTokenItem extends ServiceTokenItem {
  tenant_name: string;
  tenant_type: "personal" | "team";
  tenant_disabled: boolean;
  owner_user_id: string;
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
}

export interface AdminServiceTokenWorkspaceSummary {
  id: string;
  name: string;
  type: "personal" | "team";
  disabled: boolean;
  owner_user_id: string;
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
  member_count: number;
  active_token_count: number;
  total_token_count: number;
}

export interface AdminServiceTokenUserTarget {
  id: string;
  username: string;
  display_name: string;
  employee_no: string | null;
  department: string | null;
  email: string | null;
  role: UserRole;
  disabled: boolean;
  personal_tenant: AdminServiceTokenWorkspaceSummary | null;
  team_tenants: Array<{
    id: string;
    name: string;
    role: TenantRole;
    disabled: boolean;
    active_token_count: number;
    total_token_count: number;
  }>;
}

export interface AdminServiceTokenTargetsResponse {
  users: AdminServiceTokenUserTarget[];
  team_tenants: AdminServiceTokenWorkspaceSummary[];
  stats: {
    total_active_tokens: number;
    configured_users: number;
    total_users: number;
    configured_team_tenants: number;
    total_team_tenants: number;
  };
}

export interface AdminServiceTokensListResponse {
  items: AdminServiceTokenItem[];
  target_tenant: AdminServiceTokenWorkspaceSummary | null;
  target_user: AdminServiceTokenUserTarget | null;
  personal_tenant_initialized?: boolean;
}

export interface CreateServiceTokenResult {
  id: string;
  name: string;
  token: string;
  token_prefix: string;
  scopes: ServiceTokenScope[];
  expires_at: string | null;
  created_at: string;
  rotated_from_id?: string;
}

export interface AdminCreateServiceTokenResult extends CreateServiceTokenResult {
  tenant_id: string;
  tenant_name: string;
  tenant_type: "personal" | "team";
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
  personal_tenant_created?: boolean;
}

export interface RevealServiceTokenResult {
  id: string;
  name: string;
  token: string;
  token_prefix: string;
  expires_at: string | null;
}

export interface AdminRevealServiceTokenResult extends RevealServiceTokenResult {
  tenant_id: string;
  tenant_name: string;
  tenant_type: "personal" | "team";
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
}

export interface ServiceTokenUsageResult {
  token_id: string;
  window_days: number;
  total_calls: number;
  by_tool_status: Array<{
    tool_name: string;
    status: string;
    call_count: number;
    avg_duration_ms: number;
    last_called_at: string | null;
  }>;
}

export interface AgentToolEvent {
  callId?: string;
  turn?: number;
  name: string;
  ok: boolean;
  label: string;
  input?: Record<string, unknown>;
  summary?: string;
  output?: string;
}

export interface AgentProcess {
  statuses: string[];
  thoughts: Array<{ turn: number; content: string }>;
  tools: AgentToolEvent[];
}

export interface AgentMessage {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  tool_name?: string;
  created_at: string;
  metadata?: {
    report_id?: string;
    report_title?: string;
    tool_events?: AgentToolEvent[];
    tool_calls?: unknown[];
    reasoning_content?: string;
    process?: AgentProcess;
    model?: string;
    runtime?: string;
    aborted?: boolean;
  };
}

export interface AgentConversationSummary {
  id: string;
  title: string;
  message_count: number;
  last_message?: string;
  created_at: string;
  updated_at: string;
}

export interface AgentConversation extends AgentConversationSummary {
  messages: AgentMessage[];
  active_report: Report | null;
}

export type AgentStreamEvent =
  | { type: "connected" }
  | { type: "ping" }
  | { type: "status"; message: string }
  | { type: "assistant_start"; turn: number }
  | { type: "assistant_delta"; delta: string }
  | { type: "assistant_reasoning_delta"; delta: string }
  | {
      type: "tool_start";
      callId: string;
      name: string;
      label: string;
      input: Record<string, unknown>;
    }
  | {
      type: "tool_update";
      callId: string;
      name: string;
      label: string;
      message: string;
    }
  | {
      type: "tool_result";
      callId: string;
      name: string;
      label: string;
      ok: boolean;
      summary: string;
      output?: string;
    }
  | { type: "done"; conversation: AgentConversation }
  | { type: "error"; message: string };
