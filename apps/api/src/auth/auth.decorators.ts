import { createParamDecorator, ExecutionContext, SetMetadata } from "@nestjs/common";
import type { TenantPermission, TenantRequestContext } from "../tenants/tenant.types";
import { AuthenticatedSession, PublicUser, RequestWithAuth, UserRole } from "./auth.types";

export const IS_PUBLIC_KEY = "auth:isPublic";
export const ROLES_KEY = "auth:roles";
export const PLATFORM_ADMIN_KEY = "auth:platformAdmin";
export const SKIP_TENANT_SCOPE_KEY = "auth:skipTenantScope";
export const PERMISSIONS_KEY = "auth:permissions";
export const TENANT_OWNER_ONLY_KEY = "auth:tenantOwnerOnly";

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);

export const RequirePlatformAdmin = () => SetMetadata(PLATFORM_ADMIN_KEY, true);

export const SkipTenantScope = () => SetMetadata(SKIP_TENANT_SCOPE_KEY, true);

export const RequirePermissions = (...permissions: TenantPermission[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

export const RequireTenantOwner = () => SetMetadata(TENANT_OWNER_ONLY_KEY, true);

export const CurrentAuth = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedSession | undefined => {
    const req = ctx.switchToHttp().getRequest<RequestWithAuth>();
    return req.auth;
  },
);

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): PublicUser | undefined => {
    const req = ctx.switchToHttp().getRequest<RequestWithAuth>();
    return req.auth?.user;
  },
);

export const CurrentTenant = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): TenantRequestContext | undefined => {
    const req = ctx.switchToHttp().getRequest<RequestWithAuth>();
    return req.tenantContext;
  },
);

export const CurrentTenantId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const req = ctx.switchToHttp().getRequest<RequestWithAuth>();
    return req.tenantContext?.tenantId;
  },
);
