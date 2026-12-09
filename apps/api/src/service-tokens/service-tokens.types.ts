import type { TenantRole } from "../tenants/tenant.types";

export const MCP_SERVICE_TOKEN_SCOPES = [
  "sources:read",
  "sources:profile",
  "sync:claim",
  "documents:write",
  "documents:read",
  "documents:delete",
] as const;

export type ServiceTokenScope = (typeof MCP_SERVICE_TOKEN_SCOPES)[number];

const SCOPE_SET = new Set<string>(MCP_SERVICE_TOKEN_SCOPES);

export function isValidServiceTokenScope(value: unknown): value is ServiceTokenScope {
  return typeof value === "string" && SCOPE_SET.has(value);
}

export interface McpAuthContext {
  tokenId: string;
  tenantId: string;
  scopes: ServiceTokenScope[];
  requestId: string;
  ipAddress: string | null;
}

export interface ServiceTokenPublicView {
  id: string;
  tenant_id: string;
  name: string;
  token_prefix: string;
  scopes: ServiceTokenScope[];
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  status: "active" | "expired" | "revoked";
  can_copy: boolean;
  created_by_user_id: string | null;
  created_by_display_name: string | null;
  created_by_username: string | null;
  created_by_is_admin: boolean;
  created_at: string;
}

export interface AdminServiceTokenView extends ServiceTokenPublicView {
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
  role: "admin" | "user";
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
  items: AdminServiceTokenView[];
  target_tenant: AdminServiceTokenWorkspaceSummary | null;
  target_user: AdminServiceTokenUserTarget | null;
  personal_tenant_initialized?: boolean;
}

export interface CreateServiceTokenResponse {
  id: string;
  name: string;
  token: string;
  token_prefix: string;
  scopes: ServiceTokenScope[];
  expires_at: string | null;
  created_at: string;
  rotated_from_id?: string;
}

export interface AdminCreateServiceTokenResponse extends CreateServiceTokenResponse {
  tenant_id: string;
  tenant_name: string;
  tenant_type: "personal" | "team";
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
  personal_tenant_created?: boolean;
}

export interface RevealServiceTokenResponse {
  id: string;
  name: string;
  token: string;
  token_prefix: string;
  expires_at: string | null;
}

export interface AdminRevealServiceTokenResponse extends RevealServiceTokenResponse {
  tenant_id: string;
  tenant_name: string;
  tenant_type: "personal" | "team";
  owner_display_name: string | null;
  owner_username: string | null;
  owner_employee_no: string | null;
}

export type TokenAuthFailureReason =
  | "invalid_format"
  | "not_found"
  | "revoked"
  | "expired"
  | "tenant_disabled";

export type AuthenticateServiceTokenResult =
  | {
      ok: true;
      tokenId: string;
      tenantId: string;
      scopes: ServiceTokenScope[];
    }
  | {
      ok: false;
      reason: TokenAuthFailureReason;
      tokenId?: string;
      tenantId?: string;
    };
