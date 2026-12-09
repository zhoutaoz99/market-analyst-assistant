import { Body, Controller, Delete, Get, Param, Patch, Post, Req } from "@nestjs/common";
import { CurrentTenantId, CurrentUser, RequirePermissions } from "../auth/auth.decorators";
import { firstHeaderValue } from "../auth/auth.crypto";
import { PublicUser, RequestMeta, RequestWithAuth } from "../auth/auth.types";
import { CreateServiceTokenDto, UpdateServiceTokenScopesDto } from "./service-tokens.dto";
import { ServiceTokensService } from "./service-tokens.service";

function extractRequestMeta(req: RequestWithAuth): RequestMeta {
  const forwarded = firstHeaderValue(req.headers["x-forwarded-for"]).split(",")[0]?.trim();
  return {
    ipAddress: forwarded || req.ip || req.socket?.remoteAddress || null,
    userAgent: firstHeaderValue(req.headers["user-agent"]).trim() || null,
  };
}

@Controller("service-tokens")
@RequirePermissions("tokens:manage")
export class ServiceTokensController {
  constructor(private readonly tokens: ServiceTokensService) {}

  @Get()
  list(@CurrentTenantId() tenantId: string) {
    return this.tokens.list(tenantId);
  }

  @Post()
  create(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
    @Body() dto: CreateServiceTokenDto,
  ) {
    return this.tokens.create(tenantId, dto, actor?.id, extractRequestMeta(req));
  }

  @Delete(":id")
  revoke(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
    @Param("id") id: string,
  ) {
    return this.tokens.revoke(tenantId, id, actor?.id, extractRequestMeta(req));
  }

  @Patch(":id/scopes")
  updateScopes(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
    @Param("id") id: string,
    @Body() dto: UpdateServiceTokenScopesDto,
  ) {
    return this.tokens.updateScopes(tenantId, id, dto, actor?.id, extractRequestMeta(req));
  }

  @Post(":id/rotate")
  rotate(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
    @Param("id") id: string,
  ) {
    return this.tokens.rotate(tenantId, id, actor?.id, extractRequestMeta(req));
  }

  @Post(":id/reveal")
  reveal(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
    @Param("id") id: string,
  ) {
    return this.tokens.reveal(tenantId, id, actor?.id, extractRequestMeta(req));
  }

  @Get(":id/usage")
  usage(
    @CurrentTenantId() tenantId: string,
    @Param("id") id: string,
  ) {
    return this.tokens.usage(tenantId, id);
  }
}
