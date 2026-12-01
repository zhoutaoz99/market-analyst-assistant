import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { firstHeaderValue } from "../auth/auth.crypto";
import {
  IS_PUBLIC_KEY,
  PERMISSIONS_KEY,
  SKIP_TENANT_SCOPE_KEY,
  TENANT_OWNER_ONLY_KEY,
} from "../auth/auth.decorators";
import { RequestWithAuth } from "../auth/auth.types";
import { TENANT_HEADER_NAME, TenantPermission } from "./tenant.types";
import { TenantsService } from "./tenants.service";

@Injectable()
export class TenantContextGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tenants: TenantsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const skipTenant = this.reflector.getAllAndOverride<boolean>(SKIP_TENANT_SCOPE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skipTenant) return true;

    const req = context.switchToHttp().getRequest<RequestWithAuth>();
    const auth = req.auth;
    if (!auth) return false;

    const headerTenantId = firstHeaderValue(req.headers[TENANT_HEADER_NAME]).trim() || null;
    let tenantCtx = await this.tenants.resolveTenantContext(
      auth.user.id,
      headerTenantId,
      auth.activeTenantId,
    );

    // Self-heal if user has no workspace yet and didn't request an explicit invalid header
    if (!tenantCtx && !headerTenantId) {
      const ensured = await this.tenants.ensurePersonalTenantAndRedeemInvitations(auth.user);
      tenantCtx = await this.tenants.resolveTenantContext(
        auth.user.id,
        null,
        ensured.activeTenantId,
      );
    }

    if (!tenantCtx) {
      throw new ForbiddenException({
        message: "当前账号没有可用的工作空间，请重新登录或联系管理员",
        code: "TENANT_ACCESS_REVOKED",
      });
    }

    req.tenantContext = tenantCtx;
    return true;
  }
}

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const ownerOnly = this.reflector.getAllAndOverride<boolean>(TENANT_OWNER_ONLY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const requiredPermissions = this.reflector.getAllAndOverride<TenantPermission[] | undefined>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!ownerOnly && (!requiredPermissions || requiredPermissions.length === 0)) {
      return true;
    }

    const req = context.switchToHttp().getRequest<RequestWithAuth>();
    const tenantCtx = req.tenantContext;
    if (!tenantCtx) {
      throw new ForbiddenException("缺少有效的工作空间上下文");
    }

    if (ownerOnly && tenantCtx.membership.role !== "owner") {
      throw new ForbiddenException("仅空间所有者可执行此操作");
    }

    if (requiredPermissions && requiredPermissions.length > 0) {
      const owned = new Set(tenantCtx.permissions);
      const missing = requiredPermissions.filter((perm) => !owned.has(perm));
      if (missing.length > 0) {
        throw new ForbiddenException("当前工作空间权限不足，请联系空间管理员授权");
      }
    }

    return true;
  }
}
