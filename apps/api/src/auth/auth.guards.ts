import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { parseCookieHeader, SESSION_COOKIE_NAME } from "./auth.crypto";
import { IS_PUBLIC_KEY, PLATFORM_ADMIN_KEY, ROLES_KEY } from "./auth.decorators";
import { AuthService } from "./auth.service";
import { RequestWithAuth, UserRole } from "./auth.types";

@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<RequestWithAuth>();
    const cookies = parseCookieHeader(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    const session = await this.auth.resolveSession(token);
    if (!session) {
      throw new UnauthorizedException("登录状态已失效，请重新登录");
    }
    req.auth = session;
    return true;
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requirePlatformAdmin = this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const req = context.switchToHttp().getRequest<RequestWithAuth>();
    const user = req.auth?.user;

    if (requirePlatformAdmin) {
      if (!user || !(user.isPlatformAdmin || user.role === "admin")) {
        throw new ForbiddenException("仅平台超级管理员可访问此功能或修改平台系统配置");
      }
    }

    if (!requiredRoles || requiredRoles.length === 0) return true;

    const effectiveRole: UserRole | undefined = user
      ? user.isPlatformAdmin || user.role === "admin"
        ? "admin"
        : "user"
      : undefined;
    if (!effectiveRole || !requiredRoles.includes(effectiveRole)) {
      throw new ForbiddenException("仅管理员可访问此功能或修改系统配置");
    }
    return true;
  }
}
