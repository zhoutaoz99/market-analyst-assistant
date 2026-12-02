export const MCP_SERVICE_TOKEN_SCOPES = [
  "sources:read",
  "sources:profile",
  "sync:claim",
  "documents:write",
  "documents:read",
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
  created_at: string;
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

export interface RevealServiceTokenResponse {
  id: string;
  name: string;
  token: string;
  token_prefix: string;
  expires_at: string | null;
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
