import { BadRequestException, Body, Controller, Get, Patch, Put } from "@nestjs/common";
import {
  CurrentTenantId,
  CurrentUser,
  RequirePermissions,
  Roles,
  SkipTenantScope,
} from "../auth/auth.decorators";
import { PublicUser } from "../auth/auth.types";
import {
  clampMp2RssPollIntervalSec,
  DEFAULT_MP2RSS_BASE_URL,
  SettingsService,
} from "./settings.service";
import {
  UpdateDeliverySettingsDto,
  UpdateLlmSettingsDto,
  UpdateMp2RssPollIntervalDto,
  UpdateMp2RssSettingsDto,
} from "./settings.dto";

@Controller()
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get("system/readiness")
  getReadiness(@CurrentTenantId() tenantId?: string) {
    return this.settings.getReadiness(tenantId);
  }

  @SkipTenantScope()
  @Roles("admin")
  @Get("settings/llm")
  async getLlm() {
    return this.settings.publicView("llm", await this.settings.get("llm"));
  }

  @SkipTenantScope()
  @Roles("admin")
  @Put("settings/llm")
  async updateLlm(@Body() dto: UpdateLlmSettingsDto) {
    const current = await this.settings.get("llm");
    const next = await this.settings.update("llm", {
      ...dto,
      apiKey: dto.apiKey || current.apiKey,
    });
    return this.settings.publicView("llm", next);
  }

  @SkipTenantScope()
  @Roles("admin")
  @Get("settings/mp2rss")
  async getMp2Rss() {
    return this.settings.publicView("mp2rss", await this.settings.get("mp2rss"));
  }

  @SkipTenantScope()
  @Roles("admin")
  @Put("settings/mp2rss")
  async updateMp2Rss(@Body() dto: UpdateMp2RssSettingsDto) {
    const current = await this.settings.get("mp2rss");
    const baseUrl = normalizeHttpBaseUrl(dto.baseUrl?.trim() || DEFAULT_MP2RSS_BASE_URL);
    const feedKey = dto.feedKey?.trim() || current.feedKey;
    const pollIntervalSec =
      dto.pollIntervalSec !== undefined
        ? clampMp2RssPollIntervalSec(dto.pollIntervalSec, current.pollIntervalSec)
        : current.pollIntervalSec;
    const next = await this.settings.update("mp2rss", { baseUrl, feedKey, pollIntervalSec });
    if (pollIntervalSec !== current.pollIntervalSec) {
      await this.settings.applyMp2RssPollIntervalToSources(pollIntervalSec);
    }
    return this.settings.publicView("mp2rss", next);
  }

  @SkipTenantScope()
  @Roles("admin")
  @Patch("settings/mp2rss/poll-interval")
  async updateMp2RssPollInterval(@Body() dto: UpdateMp2RssPollIntervalDto) {
    const next = await this.settings.updateMp2RssPollInterval(dto.pollIntervalSec);
    return this.settings.publicView("mp2rss", next);
  }

  @RequirePermissions("settings:manage")
  @Get("settings/delivery")
  async getDelivery(@CurrentTenantId() tenantId: string) {
    return this.settings.publicView("delivery", await this.settings.getTenantDelivery(tenantId));
  }

  @RequirePermissions("settings:manage")
  @Put("settings/delivery")
  async updateDelivery(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: UpdateDeliverySettingsDto,
  ) {
    const next = await this.settings.updateTenantDelivery(tenantId, dto, actor?.id);
    return this.settings.publicView("delivery", next);
  }
}

function normalizeHttpBaseUrl(value: string) {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new BadRequestException("请输入有效的 Mp2RSS API Base URL");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new BadRequestException("Mp2RSS API Base URL 仅支持 HTTP/HTTPS");
  }
  parsed.hash = "";
  parsed.search = "";
  return parsed.toString().replace(/\/+$/, "");
}
