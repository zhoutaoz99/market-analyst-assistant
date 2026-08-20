import { Module } from "@nestjs/common";
import { SettingsModule } from "../settings/settings.module";
import { ProvidersController } from "./providers.controller";
import { WeRssProvider } from "./werss.provider";

@Module({
  imports: [SettingsModule],
  controllers: [ProvidersController],
  providers: [WeRssProvider],
  exports: [WeRssProvider],
})
export class ProvidersModule {}

