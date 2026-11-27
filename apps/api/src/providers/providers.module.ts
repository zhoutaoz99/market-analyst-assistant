import { Module } from "@nestjs/common";
import { FetchersModule } from "../fetchers/fetchers.module";
import { SettingsModule } from "../settings/settings.module";
import { Mp2RssProvider } from "./mp2rss.provider";
import { ProvidersController } from "./providers.controller";

@Module({
  imports: [SettingsModule, FetchersModule],
  controllers: [ProvidersController],
  providers: [Mp2RssProvider],
  exports: [Mp2RssProvider],
})
export class ProvidersModule {}
