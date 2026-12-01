import { Controller, Get, HttpCode, HttpStatus, Param, Post, Req } from "@nestjs/common";
import { extractRequestMeta } from "../auth/auth.crypto";
import { CurrentAuth, CurrentUser, SkipTenantScope } from "../auth/auth.decorators";
import { AuthenticatedSession, PublicUser, RequestWithAuth } from "../auth/auth.types";
import { TenantsService } from "./tenants.service";

@SkipTenantScope()
@Controller("invitations")
export class InvitationsController {
  constructor(private readonly tenants: TenantsService) {}

  @Get(":token")
  preview(@Param("token") token: string, @CurrentUser() user: PublicUser) {
    return this.tenants.previewInvitation(token, user.id);
  }

  @HttpCode(HttpStatus.OK)
  @Post(":token/accept")
  accept(
    @Param("token") token: string,
    @CurrentAuth() auth: AuthenticatedSession,
    @Req() req: RequestWithAuth,
  ) {
    return this.tenants.acceptInvitation(
      token,
      auth.user,
      auth.sessionId,
      extractRequestMeta(req),
    );
  }
}
