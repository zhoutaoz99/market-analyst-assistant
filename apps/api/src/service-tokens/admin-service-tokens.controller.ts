import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { extractRequestMeta } from "../auth/auth.crypto";
import { CurrentUser, Roles, SkipTenantScope } from "../auth/auth.decorators";
import { PublicUser, RequestWithAuth } from "../auth/auth.types";
import { AdminCreateServiceTokenDto, UpdateServiceTokenScopesDto } from "./service-tokens.dto";
import { ServiceTokensService } from "./service-tokens.service";

@SkipTenantScope()
@Controller("admin/service-tokens")
@Roles("admin")
export class AdminServiceTokensController {
  constructor(private readonly tokens: ServiceTokensService) {}

  @Get("targets")
  listTargets(@Query("search") search?: string) {
    return this.tokens.listAdminTargets(search);
  }

  @Get()
  list(
    @Query("tenantId") tenantId?: string,
    @Query("userId") userId?: string,
    @Query("search") search?: string,
  ) {
    return this.tokens.listForAdmin({ tenantId, userId, search });
  }

  @Post()
  create(
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
    @Body() dto: AdminCreateServiceTokenDto,
  ) {
    return this.tokens.createForAdmin(dto, actor.id, extractRequestMeta(req));
  }

  @Post(":id/reveal")
  reveal(
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
    @Param("id") id: string,
  ) {
    return this.tokens.revealForAdmin(id, actor.id, extractRequestMeta(req));
  }

  @Post(":id/rotate")
  rotate(
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
    @Param("id") id: string,
  ) {
    return this.tokens.rotateForAdmin(id, actor.id, extractRequestMeta(req));
  }

  @Patch(":id/scopes")
  updateScopes(
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
    @Param("id") id: string,
    @Body() dto: UpdateServiceTokenScopesDto,
  ) {
    return this.tokens.updateScopesForAdmin(id, dto, actor.id, extractRequestMeta(req));
  }

  @Delete(":id")
  revoke(
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
    @Param("id") id: string,
  ) {
    return this.tokens.revokeForAdmin(id, actor.id, extractRequestMeta(req));
  }

  @Get(":id/usage")
  usage(@Param("id") id: string) {
    return this.tokens.usageForAdmin(id);
  }
}
