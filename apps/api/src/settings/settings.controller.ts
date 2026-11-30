import { BadRequestException, Body, Controller, Get, Put } from "@nestjs/common";
import { Roles } from "../auth/auth.decorators";
import { DEFAULT_MP2RSS_BASE_URL, SettingsService } from "./settings.service";
import {
  UpdateDeliverySettingsDto,
  UpdateLlmSettingsDto,
  UpdateMp2RssSettingsDto,
} from "./settings.dto";

@Controller()
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get("system/readiness")
  getReadiness() {
    return this.settings.getReadiness();
  }

  @Roles("admin")
  @Get("settings/llm")
  async getLlm() {
    return this.settings.publicView("llm", await this.settings.get("llm"));
  }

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

  @Roles("admin")
  @Get("settings/mp2rss")
  async getMp2Rss() {
    return this.settings.publicView("mp2rss", await this.settings.get("mp2rss"));
  }

  @Roles("admin")
  @Put("settings/mp2rss")
  async updateMp2Rss(@Body() dto: UpdateMp2RssSettingsDto) {
    const current = await this.settings.get("mp2rss");
    const baseUrl = normalizeHttpBaseUrl(dto.baseUrl?.trim() || DEFAULT_MP2RSS_BASE_URL);
    const feedKey = dto.feedKey?.trim() || current.feedKey;
    const next = await this.settings.update("mp2rss", { baseUrl, feedKey });
    return this.settings.publicView("mp2rss", next);
  }

  @Roles("admin")
  @Get("settings/delivery")
  async getDelivery() {
    return this.settings.publicView("delivery", await this.settings.get("delivery"));
  }

  @Roles("admin")
  @Put("settings/delivery")
  async updateDelivery(@Body() dto: UpdateDeliverySettingsDto) {
    const current = await this.settings.get("delivery");
    const next = await this.settings.update("delivery", {
      ...dto,
      smtpPassword: dto.smtpPassword || current.smtpPassword,
      webhookUrl: dto.webhookUrl ?? current.webhookUrl,
      webhookBearerToken: dto.webhookBearerToken || current.webhookBearerToken,
    });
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
