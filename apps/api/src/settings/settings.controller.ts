import { Body, Controller, Get, Put } from "@nestjs/common";
import { SettingsService } from "./settings.service";
import {
  UpdateDeliverySettingsDto,
  UpdateLlmSettingsDto,
  UpdateWeRssSettingsDto,
} from "./settings.dto";

@Controller("settings")
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get("werss")
  async getWeRss() {
    return this.settings.publicView("werss", await this.settings.get("werss"));
  }

  @Put("werss")
  async updateWeRss(@Body() dto: UpdateWeRssSettingsDto) {
    const current = await this.settings.get("werss");
    const next = await this.settings.update("werss", {
      ...dto,
      accessKey: dto.accessKey || current.accessKey,
      secretKey: dto.secretKey || current.secretKey,
    });
    return this.settings.publicView("werss", next);
  }

  @Get("llm")
  async getLlm() {
    return this.settings.publicView("llm", await this.settings.get("llm"));
  }

  @Put("llm")
  async updateLlm(@Body() dto: UpdateLlmSettingsDto) {
    const current = await this.settings.get("llm");
    const next = await this.settings.update("llm", {
      ...dto,
      apiKey: dto.apiKey || current.apiKey,
    });
    return this.settings.publicView("llm", next);
  }

  @Get("delivery")
  async getDelivery() {
    return this.settings.publicView("delivery", await this.settings.get("delivery"));
  }

  @Put("delivery")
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
