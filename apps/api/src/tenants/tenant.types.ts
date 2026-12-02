export const DEFAULT_TENANT_ID = "tnt_default";
export const TENANT_HEADER_NAME = "x-tenant-id";

export type TenantType = "personal" | "team";
export type TenantRole = "owner" | "admin" | "editor" | "viewer";
export type TenantMemberStatus = "active" | "disabled";
export type TenantInviteType = "link" | "employee_no";

export const ALL_TENANT_PERMISSIONS = [
  "dashboard:read",
  "sources:read",
  "sources:write",
  "documents:read",
  "documents:import",
  "documents:delete",
  "reports:read",
  "reports:write",
  "reports:send",
  "schedules:read",
  "schedules:write",
  "agent:use",
  "members:read",
  "members:manage",
  "settings:manage",
  "tokens:manage",
  "tenant:manage",
] as const;

export type TenantPermission = (typeof ALL_TENANT_PERMISSIONS)[number];

export interface PermissionDefinition {
  code: TenantPermission;
  label: string;
  group: string;
  description: string;
}

export const PERMISSION_DEFINITIONS: PermissionDefinition[] = [
  { code: "dashboard:read", label: "查看情报总览", group: "情报浏览", description: "访问情报总览统计与趋势面板" },
  { code: "sources:read", label: "查看公众号订阅", group: "数据源管理", description: "查看本空间分组与订阅公众号列表" },
  { code: "sources:write", label: "管理公众号与分组", group: "数据源管理", description: "新增、编辑、启停、同步与取消订阅公众号及分组" },
  { code: "documents:read", label: "浏览文章与时间线", group: "文章资料库", description: "检索全文、查看时间线与沉浸式阅读文章" },
  { code: "documents:import", label: "导入公众号文章", group: "文章资料库", description: "单条或批量粘贴微信链接导入文章" },
  { code: "documents:delete", label: "移除文章", group: "文章资料库", description: "从本空间文章资料库中移除文章" },
  { code: "reports:read", label: "查看研报归档", group: "报告与投递", description: "阅读已生成研报及历史版本" },
  { code: "reports:write", label: "生成与编辑研报", group: "报告与投递", description: "手动生成、在线编辑与删除研报" },
  { code: "reports:send", label: "手动投递研报", group: "报告与投递", description: "将研报发送至邮件或 Webhook 群机器人" },
  { code: "schedules:read", label: "查看定时计划", group: "报告与投递", description: "查看日报/周报/月报自动推送计划" },
  { code: "schedules:write", label: "管理定时计划", group: "报告与投递", description: "创建、修改、启停与删除定时推送计划" },
  { code: "agent:use", label: "使用智能报告助手", group: "AI 助手", description: "发起多轮检索对话与研报精修（对话个人私密）" },
  { code: "members:read", label: "查看成员与邀请", group: "空间管理", description: "查看本空间成员列表、角色与邀请链接" },
  { code: "members:manage", label: "管理成员与权限", group: "空间管理", description: "邀请/添加/移除成员并调整角色与细粒度权限" },
  { code: "settings:manage", label: "配置投递通道", group: "空间管理", description: "管理本空间 SMTP 邮件与 Webhook 投递通道" },
  { code: "tokens:manage", label: "管理服务令牌", group: "空间管理", description: "创建、轮换、吊销本空间 MCP 服务令牌并查看调用统计" },
  { code: "tenant:manage", label: "管理空间设置", group: "空间管理", description: "修改空间名称与基础信息（转让/解散仅限所有者）" },
];

export const ROLE_DEFAULT_PERMISSIONS: Record<TenantRole, readonly TenantPermission[]> = {
  owner: ALL_TENANT_PERMISSIONS,
  admin: ALL_TENANT_PERMISSIONS,
  editor: [
    "dashboard:read",
    "sources:read",
    "sources:write",
    "documents:read",
    "documents:import",
    "documents:delete",
    "reports:read",
    "reports:write",
    "reports:send",
    "schedules:read",
    "schedules:write",
    "agent:use",
  ],
  viewer: [
    "dashboard:read",
    "sources:read",
    "documents:read",
    "reports:read",
    "schedules:read",
  ],
};

export interface CustomPermissionsPatch {
  grant?: TenantPermission[];
  revoke?: TenantPermission[];
}

const PERMISSION_SET = new Set<string>(ALL_TENANT_PERMISSIONS);

export function isValidPermission(value: unknown): value is TenantPermission {
  return typeof value === "string" && PERMISSION_SET.has(value);
}

export function sanitizeCustomPermissions(
  input: unknown,
): CustomPermissionsPatch | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as { grant?: unknown; revoke?: unknown };
  const grant = Array.isArray(raw.grant)
    ? Array.from(new Set(raw.grant.filter(isValidPermission)))
    : [];
  const grantSet = new Set(grant);
  const revoke = Array.isArray(raw.revoke)
    ? Array.from(new Set(raw.revoke.filter((item): item is TenantPermission => isValidPermission(item) && !grantSet.has(item))))
    : [];
  if (grant.length === 0 && revoke.length === 0) return null;
  const out: CustomPermissionsPatch = {};
  if (grant.length > 0) out.grant = grant;
  if (revoke.length > 0) out.revoke = revoke;
  return out;
}

export function resolveEffectivePermissions(
  role: TenantRole,
  customPermissions?: CustomPermissionsPatch | null,
): TenantPermission[] {
  if (role === "owner") {
    return [...ALL_TENANT_PERMISSIONS];
  }
  const set = new Set<TenantPermission>(ROLE_DEFAULT_PERMISSIONS[role] ?? ROLE_DEFAULT_PERMISSIONS.viewer);
  const clean = sanitizeCustomPermissions(customPermissions);
  if (clean?.grant) {
    for (const perm of clean.grant) set.add(perm);
  }
  if (clean?.revoke) {
    for (const perm of clean.revoke) set.delete(perm);
  }
  return ALL_TENANT_PERMISSIONS.filter((perm) => set.has(perm));
}

export function buildCustomPermissionsFromTarget(
  role: TenantRole,
  targetPermissions: TenantPermission[],
): CustomPermissionsPatch | null {
  if (role === "owner") return null;
  const defaults = new Set<TenantPermission>(ROLE_DEFAULT_PERMISSIONS[role]);
  const target = new Set<TenantPermission>(targetPermissions.filter(isValidPermission));
  const grant = ALL_TENANT_PERMISSIONS.filter((perm) => target.has(perm) && !defaults.has(perm));
  const revoke = ALL_TENANT_PERMISSIONS.filter((perm) => defaults.has(perm) && !target.has(perm));
  if (grant.length === 0 && revoke.length === 0) return null;
  const out: CustomPermissionsPatch = {};
  if (grant.length > 0) out.grant = grant;
  if (revoke.length > 0) out.revoke = revoke;
  return out;
}

export interface TenantRow {
  id: string;
  name: string;
  slug: string | null;
  type: TenantType;
  owner_user_id: string;
  disabled: boolean;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface TenantMemberRow {
  id: string;
  tenant_id: string;
  user_id: string;
  role: TenantRole;
  custom_permissions: CustomPermissionsPatch | null;
  status: TenantMemberStatus;
  invited_by_user_id: string | null;
  joined_at: Date | string;
  updated_at: Date | string;
}

export interface TenantInvitationRow {
  id: string;
  tenant_id: string;
  invite_type: TenantInviteType;
  token_hash: string | null;
  target_employee_no: string | null;
  role: Exclude<TenantRole, "owner">;
  custom_permissions: CustomPermissionsPatch | null;
  max_uses: number;
  used_count: number;
  expires_at: Date | string;
  revoked_at: Date | string | null;
  created_by_user_id: string | null;
  created_at: Date | string;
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

export interface TenantRequestContext {
  tenantId: string;
  tenant: {
    id: string;
    name: string;
    slug: string | null;
    type: TenantType;
    ownerUserId: string;
    disabled: boolean;
    createdAt: string;
    updatedAt: string;
  };
  membership: {
    id: string;
    role: TenantRole;
    customPermissions: CustomPermissionsPatch | null;
    status: TenantMemberStatus;
    joinedAt: string;
  };
  permissions: TenantPermission[];
}
