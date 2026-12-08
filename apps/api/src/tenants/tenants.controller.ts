import {
  BadRequestException,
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
import {
  PollWeComQrDto,
  TestWeComDeliveryDto,
  UpdateDeliverySettingsDto,
} from "../settings/settings.dto";
import { SettingsService } from "../settings/settings.service";
import { parseWeComChatIds, WeComBotService } from "../settings/wecom-bot.service";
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
    private readonly wecomBot: WeComBotService,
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
    if (next.wecomDefaultChatId) {
      this.wecomBot.stopBackgroundListenerForTenant(ctx.tenantId);
    } else if (next.wecomBotId && next.wecomBotSecret) {
      const currentStatus = this.wecomBot.getBackgroundListenerStatus(ctx.tenantId);
      if (currentStatus.state !== "listening" || currentStatus.botId !== next.wecomBotId) {
        this.launchSilentWeComActivation(ctx, actor.id, next.wecomBotId, next.wecomBotSecret);
      }
    }
    return this.settings.publicView("delivery", next);
  }

  @RequirePermissions("settings:manage")
  @HttpCode(HttpStatus.OK)
  @Post("current/settings/delivery/wecom/qrcode/generate")
  async generateWeComQrCode() {
    return this.wecomBot.generateQrCode();
  }

  @RequirePermissions("settings:manage")
  @HttpCode(HttpStatus.OK)
  @Post("current/settings/delivery/wecom/qrcode/poll")
  async pollWeComQrCode(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentUser() actor: PublicUser,
    @Body() dto: PollWeComQrDto,
  ) {
    const result = await this.wecomBot.pollQrCode(dto.scode);
    if (result.status === "success" && result.botId && result.secret) {
      const prev = await this.settings.getTenantDelivery(ctx.tenantId);
      const next = await this.settings.updateTenantDelivery(
        ctx.tenantId,
        {
          wecomBotId: result.botId,
          wecomBotSecret: result.secret,
        },
        actor.id,
      );
      // Automatically start silent background activation if recipient is not yet set
      // or a brand-new bot was just scanned.
      const botChanged = prev.wecomBotId !== result.botId;
      const activation =
        !next.wecomDefaultChatId || botChanged
          ? this.launchSilentWeComActivation(ctx, actor.id, result.botId, result.secret)
          : this.wecomBot.getBackgroundListenerStatus(ctx.tenantId);
      return {
        status: "success",
        botId: result.botId,
        delivery: this.settings.publicView("delivery", next),
        activation,
      };
    }
    return {
      status: result.status,
      ...(result.reason ? { reason: result.reason } : {}),
    };
  }

  @RequirePermissions("settings:manage")
  @Get("current/settings/delivery/wecom/activation")
  async getWeComActivationStatus(@CurrentTenant() ctx: TenantRequestContext) {
    const delivery = await this.settings.getTenantDelivery(ctx.tenantId);
    const activation = this.wecomBot.getBackgroundListenerStatus(ctx.tenantId);
    return {
      activation,
      delivery: this.settings.publicView("delivery", delivery),
    };
  }

  @RequirePermissions("settings:manage")
  @HttpCode(HttpStatus.OK)
  @Post("current/settings/delivery/wecom/capture-recipient")
  async captureWeComRecipient(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentUser() actor: PublicUser,
  ) {
    const current = await this.settings.getTenantDelivery(ctx.tenantId);
    if (!current.wecomBotId || !current.wecomBotSecret) {
      throw new BadRequestException("请先扫码绑定企业微信 AI 机器人");
    }
    const activation = this.launchSilentWeComActivation(
      ctx,
      actor.id,
      current.wecomBotId,
      current.wecomBotSecret,
    );
    return {
      activation,
      delivery: this.settings.publicView("delivery", current),
    };
  }

  @RequirePermissions("settings:manage")
  @HttpCode(HttpStatus.OK)
  @Post("current/settings/delivery/wecom/test")
  async testWeComDelivery(
    @CurrentTenant() ctx: TenantRequestContext,
    @Body() dto: TestWeComDeliveryDto,
  ) {
    const config = await this.settings.getTenantDelivery(ctx.tenantId);
    if (!config.wecomBotId || !config.wecomBotSecret) {
      throw new BadRequestException("当前工作空间尚未绑定企业微信 AI 机器人");
    }
    const targets = parseWeComChatIds(dto.chatId || config.wecomDefaultChatId);
    if (!targets.length) {
      throw new BadRequestException("尚未检测到接收人：请在企业微信打开机器人并发送“1”以完成激活");
    }
    const sendMode = (dto.sendMode ?? config.wecomSendMode) === "markdown" ? "markdown" : "file";
    const nowText = new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    const markdown = [
      `> 工作空间：**${ctx.tenant.name}**`,
      `> 发送时间：${nowText}`,
      `> 推送形式：${sendMode === "file" ? "Markdown 文档附件（.md）" : "对话内直接展开（Markdown 文本）"}`,
      "",
      "企业微信 AI 机器人私聊投递通道连通正常！后续在「报告中心」手动投递或配置定时推送计划时勾选 **企业微信（私聊）**，研报将按上述形式自动推送至此窗口。",
    ].join("\n");

    for (const chatId of targets) {
      try {
        if (sendMode === "file") {
          const summaryMarkdown = [
            "### 📄 市场情报助手 · 企业微信连通性测试",
            `> **工作空间**：${ctx.tenant.name} · **时间**：${nowText}`,
            "",
            "企业微信私聊推送通道连通正常！正式推送研报时，系统会先发送精炼的「标题 + 核心导读」，紧接着在下方附上完整的 Markdown 文档。",
            "",
            "📎 测试文档已附在下方，点击即可预览排版效果。",
          ].join("\n");
          await this.wecomBot.sendMarkdownFile({
            botId: config.wecomBotId,
            secret: config.wecomBotSecret,
            chatId,
            title: "市场情报助手 · 企业微信连通性测试",
            markdown,
            summaryMarkdown,
          });
        } else {
          await this.wecomBot.sendMarkdown({
            botId: config.wecomBotId,
            secret: config.wecomBotSecret,
            chatId,
            title: "市场情报助手 · 企业微信连通性测试",
            markdown,
          });
        }
      } catch (error) {
        throw new BadRequestException(
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return {
      ok: true,
      sentTo: targets,
      message:
        sendMode === "file"
          ? `测试 Markdown 文档（.md）已成功推送至企业微信（${targets.join("、")}）`
          : `测试消息已成功推送至企业微信（${targets.join("、")}）`,
    };
  }

  @RequirePermissions("settings:manage")
  @Delete("current/settings/delivery/wecom")
  async unbindWeComBot(
    @CurrentTenant() ctx: TenantRequestContext,
    @CurrentUser() actor: PublicUser,
  ) {
    this.wecomBot.stopBackgroundListenerForTenant(ctx.tenantId, true);
    const next = await this.settings.clearTenantWeComBot(ctx.tenantId, actor.id);
    return this.settings.publicView("delivery", next);
  }

  private launchSilentWeComActivation(
    ctx: TenantRequestContext,
    actorId: string,
    botId: string,
    secret: string,
  ) {
    return this.wecomBot.startBackgroundRecipientListener({
      tenantId: ctx.tenantId,
      botId,
      secret,
      workspaceName: ctx.tenant.name,
      onCaptured: async (userId) => {
        const latest = await this.settings.getTenantDelivery(ctx.tenantId);
        const merged = parseWeComChatIds([
          ...parseWeComChatIds(latest.wecomDefaultChatId),
          userId,
        ]).join(", ");
        await this.settings.updateTenantDelivery(
          ctx.tenantId,
          { wecomDefaultChatId: merged },
          actorId,
        );
      },
    });
  }
}
