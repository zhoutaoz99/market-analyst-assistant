import type { UserRole } from "../auth/auth.types";
import type { TenantRole } from "../tenants/tenant.types";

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

export interface AdminSourceItem {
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
  id: string;
  group_id: string | null;
  platform: string;
  name: string;
  canonical_key: string | null;
  enabled: boolean;
  priority: number;
  poll_interval_sec: number;
  next_poll_at: string | null;
  last_document_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  group_name: string | null;
  group_color: string | null;
  binding_id: string | null;
  provider: string | null;
  provider_source_id: string | null;
  avatar_url: string | null;
  site_url: string | null;
  site_name: string | null;
  profile_status: string | null;
  skill: string | null;
  skill_version: string | null;
  skill_origin: string | null;
  provider_config: Record<string, unknown> | null;
  provider_status: string;
  last_success_at: string | null;
  last_sync_created: number | null;
  last_error_at: string | null;
  last_error: string | null;
  document_count: number;
}

export interface AdminSourcesListResponse {
  items: AdminSourceItem[];
  groups: AdminSourceGroupItem[];
  target_tenant: AdminSourceWorkspaceSummary | null;
  target_user: AdminSourceUserTarget | null;
  personal_tenant_initialized?: boolean;
}
