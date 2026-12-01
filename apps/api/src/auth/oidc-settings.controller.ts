import { Body, Controller, Get, Post, Put, Req } from "@nestjs/common";
import { UpdateOidcSettingsDto } from "../settings/settings.dto";
import { SettingsService } from "../settings/settings.service";
import { AuthAuditService } from "./auth.audit.service";
import { extractRequestMeta } from "./auth.crypto";
import { CurrentUser, Roles, SkipTenantScope } from "./auth.decorators";
import { PublicUser, RequestWithAuth } from "./auth.types";
import { OidcService, validateOidcSettingsUpdate } from "./oidc.service";

@SkipTenantScope()
@Controller("settings/oidc")
@Roles("admin")
export class OidcSettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly oidc: OidcService,
    private readonly audit: AuthAuditService,
  ) {}

  @Get()
  async getOidc() {
    return this.settings.publicView("oidc", await this.settings.get("oidc"));
  }

  @Put()
  async updateOidc(
    @Body() dto: UpdateOidcSettingsDto,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
  ) {
    const current = await this.settings.get("oidc");
    const validated = validateOidcSettingsUpdate(dto, current);
    const next = await this.settings.update("oidc", validated);
    this.oidc.clearCaches();
    await this.audit.record({
      eventType: "settings.oidc.updated",
      actorUserId: actor.id,
      meta: extractRequestMeta(req),
      detail: {
        enabled: next.enabled,
        issuer: next.issuer,
        clientId: next.clientId,
        isPublic: next.isPublic,
        allowJit: next.allowJit,
        requireEmployeeNo: next.requireEmployeeNo,
        localLoginEnabled: next.localLoginEnabled,
        sessionTtlHours: next.sessionTtlHours,
      },
    });
    return this.settings.publicView("oidc", next);
  }

  @Post("test")
  testOidc() {
    return this.oidc.testConnection();
  }
}
