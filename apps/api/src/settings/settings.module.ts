import { Module } from "@nestjs/common";
import { SettingsController } from "./settings.controller";
import { SettingsService } from "./settings.service";
import { WeComBotService } from "./wecom-bot.service";

@Module({
  controllers: [SettingsController],
  providers: [SettingsService, WeComBotService],
  exports: [SettingsService, WeComBotService],
})
export class SettingsModule {}

