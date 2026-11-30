import { createParamDecorator, ExecutionContext, SetMetadata } from "@nestjs/common";
import { AuthenticatedSession, PublicUser, RequestWithAuth, UserRole } from "./auth.types";

export const IS_PUBLIC_KEY = "auth:isPublic";
export const ROLES_KEY = "auth:roles";

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);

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
