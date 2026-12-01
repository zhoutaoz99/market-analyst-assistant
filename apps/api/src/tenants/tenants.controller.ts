import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import { extractRequestMeta } from "../auth/auth.crypto";
import {
  CurrentAuth,
  CurrentTenant,
  CurrentUser,
  RequirePermissions,
  RequireTenantOwner,
  SkipTenantScope,
} from "../auth/auth.decorators";
import { AuthenticatedSession, PublicUser, RequestWithAuth } from "../auth/auth.types";
import { UpdateDeliverySettingsDto } from "../settings/settings.dto";
import { SettingsService } from "../settings/settings.service";
import { TenantRequestContext } from "./tenant.types";
import {
  AddTenantMemberDto,
  CreateTenantDto,
  CreateTenantInvitationDto,
  SwitchTenantDto,
  TransferTenantDto,
  UpdateTenantDto,
  UpdateTenantMemberDto,
} from "./tenants.dto";
import { TenantsService } from "./tenants.service";

@Controller("tenants")
export class TenantsController {
  constructor(
    private readonly tenants: TenantsService,
    private readonly settings: SettingsService,
  ) {}

  @SkipTenantScope()
  @Get()
  async listMyTenants(@CurrentUser() user: PublicUser) {
    return { items: await this.tenants.listUserTenants(user.id) };
  }

  @SkipTenantScope()
  @Post()
  async createTeamTenant(
    @CurrentAuth() auth: AuthenticatedSession,
    @Body() dto: CreateTenantDto,
    @Req() req: RequestWithAuth,
  ) {
    const ctx = await this.tenants.createTeamTenant(
      auth.user,
      dto,
      auth.sessionId,
      extractRequestMeta(req),
    );
    const tenants = await this.tenants.listUserTenants(auth.user.id);
    return { currentTenant: ctx.tenant, membership: ctx.membership, permissions: ctx.permissions, tenants };
  }

  @SkipTenantScope()
  @HttpCode(HttpStatus.OK)
  @Post("switch")
  async switchTenant(
    @CurrentAuth() auth: AuthenticatedSession,
    @Body() dto: SwitchTenantDto,
    @Req() req: RequestWithAuth,
  ) {
    const ctx = await this.tenants.switchTenant(
      auth.user,
      auth.sessionId,
      dto.tenantId,
      extractRequestMeta(req),
    );
    const tenants = await this.tenants.listUserTenants(auth.user.id);
    return { currentTenant: ctx.tenant, membership: ctx.membership, permissions: ctx.permissions, tenants };
  }

  @Get("current")
  getCurrent(@CurrentTenant() ctx: TenantRequestContext) {
    return {
      tenant: ctx.tenant,
      membership: ctx.membership,
      permissions: ctx.permissions,
    };
  }

  @RequirePermissions("tenant:manage")
  @Patch("current")
  updateCurrent(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentUser() actor: PublicUser,
    @Body() dto: UpdateTenantDto,
    @Req() req: RequestWithAuth,
  ) {
    return this.tenants.updateCurrentTenant(ctx, dto, actor, extractRequestMeta(req));
  }

  @RequireTenantOwner()
  @HttpCode(HttpStatus.OK)
  @Post("current/transfer")
  transfer(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentUser() actor: PublicUser,
    @Body() dto: TransferTenantDto,
    @Req() req: RequestWithAuth,
  ) {
    return this.tenants.transferOwnership(ctx, dto.targetUserId, actor, extractRequestMeta(req));
  }

  @RequireTenantOwner()
  @Delete("current")
  deleteCurrent(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentAuth() auth: AuthenticatedSession,
    @Req() req: RequestWithAuth,
  ) {
    return this.tenants.deleteCurrentTenant(ctx, auth.user, auth.sessionId, extractRequestMeta(req));
  }

  @HttpCode(HttpStatus.OK)
  @Post("current/leave")
  leaveCurrent(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentAuth() auth: AuthenticatedSession,
    @Req() req: RequestWithAuth,
  ) {
    return this.tenants.leaveCurrentTenant(ctx, auth.user, auth.sessionId, extractRequestMeta(req));
  }

  @RequirePermissions("members:manage")
  @Get("current/directory")
  searchDirectory(
    @CurrentTenant() ctx: TenantRequestContext,
    @Query("q") q?: string,
  ) {
    return this.tenants.searchUserDirectory(ctx, q ?? "");
  }

  @RequirePermissions("members:read")
  @Get("current/members")
  listMembers(@CurrentTenant() ctx: TenantRequestContext) {
    return this.tenants.listMembers(ctx.tenantId);
  }

  @RequirePermissions("members:manage")
  @Post("current/members")
  addMember(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentUser() actor: PublicUser,
    @Body() dto: AddTenantMemberDto,
    @Req() req: RequestWithAuth,
  ) {
    return this.tenants.addMember(ctx, dto, actor, extractRequestMeta(req));
  }

  @RequirePermissions("members:manage")
  @Patch("current/members/:memberId")
  updateMember(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentUser() actor: PublicUser,
    @Param("memberId") memberId: string,
    @Body() dto: UpdateTenantMemberDto,
    @Req() req: RequestWithAuth,
  ) {
    return this.tenants.updateMember(ctx, memberId, dto, actor, extractRequestMeta(req));
  }

  @RequirePermissions("members:manage")
  @Delete("current/members/:memberId")
  removeMember(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentUser() actor: PublicUser,
    @Param("memberId") memberId: string,
    @Req() req: RequestWithAuth,
  ) {
    return this.tenants.removeMember(ctx, memberId, actor, extractRequestMeta(req));
  }

  @RequirePermissions("members:read")
  @Get("current/invitations")
  listInvitations(@CurrentTenant() ctx: TenantRequestContext) {
    return this.tenants.listInvitations(ctx.tenantId);
  }

  @RequirePermissions("members:manage")
  @Post("current/invitations")
  createInvitation(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentUser() actor: PublicUser,
    @Body() dto: CreateTenantInvitationDto,
    @Req() req: RequestWithAuth,
  ) {
    return this.tenants.createInvitation(ctx, dto, actor, extractRequestMeta(req));
  }

  @RequirePermissions("members:manage")
  @Delete("current/invitations/:id")
  revokeInvitation(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentUser() actor: PublicUser,
    @Param("id") id: string,
    @Req() req: RequestWithAuth,
  ) {
    return this.tenants.revokeInvitation(ctx, id, actor, extractRequestMeta(req));
  }

  @RequirePermissions("members:read")
  @Get("current/audit-logs")
  auditLogs(
    @CurrentTenant() ctx: TenantRequestContext,
    @Query("limit") limit?: string,
  ) {
    return this.tenants.listTenantAuditLogs(ctx.tenantId, Number(limit ?? 80));
  }

  @RequirePermissions("settings:manage")
  @Get("current/settings/delivery")
  async getTenantDelivery(@CurrentTenant() ctx: TenantRequestContext) {
    return this.settings.publicView("delivery", await this.settings.getTenantDelivery(ctx.tenantId));
  }

  @RequirePermissions("settings:manage")
  @Put("current/settings/delivery")
  async updateTenantDelivery(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentUser() actor: PublicUser,
    @Body() dto: UpdateDeliverySettingsDto,
  ) {
    const next = await this.settings.updateTenantDelivery(ctx.tenantId, dto, actor.id);
    return this.settings.publicView("delivery", next);
  }
}
