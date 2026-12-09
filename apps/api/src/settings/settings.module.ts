import { Module } from "@nestjs/common";
import { MicrosoftMailService } from "./microsoft-mail.service";
import { SettingsController } from "./settings.controller";
import { SettingsService } from "./settings.service";
import { WeComBotService } from "./wecom-bot.service";

@Module({
  controllers: [SettingsController],
  providers: [SettingsService, WeComBotService, MicrosoftMailService],
  exports: [SettingsService, WeComBotService, MicrosoftMailService],
})
export class SettingsModule {}

