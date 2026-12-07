import type { TenantRequestContext } from "../tenants/tenant.types";

export type UserRole = "admin" | "user";
export type AuthSource = "local" | "wec_work";

export const SYSTEM_ADMIN_USERNAME = "admin";
export const SYSTEM_ADMIN_ACCOUNT_TYPE = "system_admin";
export const LOCAL_ADMIN_ACCOUNT_TYPE = "local_admin";

export interface UserRow {
  id: string;
  username: string;
  employee_no: string | null;
  display_name: string;
  email: string | null;
  department: string | null;
  department_id: string | null;
  leader: string | null;
  role: UserRole;
  is_platform_admin?: boolean;
  default_tenant_id?: string | null;
  disabled: boolean;
  password_hash: string | null;
  oidc_sub: string | null;
  auth_source: AuthSource;
  last_login_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface PublicUser {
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
}

export interface AuthenticatedSession {
  sessionId: string;
  user: PublicUser;
  authMethod: AuthSource;
  employeeNo: string | null;
  oidcSub: string | null;
  oidcSid: string | null;
  activeTenantId: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface RequestWithAuth {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  protocol?: string;
  secure?: boolean;
  socket?: { remoteAddress?: string };
  auth?: AuthenticatedSession;
  tenantContext?: TenantRequestContext;
}

function toIsoString(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

export function toPublicUser(row: UserRow): PublicUser {
  const isPlatformAdmin = Boolean(row.is_platform_admin ?? row.role === "admin");
  return {
    id: row.id,
    username: row.username,
    employeeNo: row.employee_no ?? null,
    displayName: row.display_name,
    email: row.email ?? null,
    department: row.department ?? null,
    departmentId: row.department_id ?? null,
    leader: row.leader ?? null,
    role: isPlatformAdmin ? "admin" : "user",
    isPlatformAdmin,
    defaultTenantId: row.default_tenant_id ?? null,
    disabled: Boolean(row.disabled),
    authSource: row.auth_source === "wec_work" ? "wec_work" : "local",
    hasPassword: Boolean(row.password_hash),
    lastLoginAt: toIsoString(row.last_login_at),
    createdAt: toIsoString(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIsoString(row.updated_at) ?? new Date().toISOString(),
  };
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function normalizeEmployeeNo(raw: string | null | undefined): string | null {
  const cleaned = (raw ?? "").trim().toUpperCase();
  return cleaned ? cleaned : null;
}
