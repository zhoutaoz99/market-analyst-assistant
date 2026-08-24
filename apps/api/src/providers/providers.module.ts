import { Module } from "@nestjs/common";
import { SettingsModule } from "../settings/settings.module";
import { FetchersModule } from "../fetchers/fetchers.module";
import { ProvidersController } from "./providers.controller";
import { RssProvider } from "./rss.provider";
import { WeRssProvider } from "./werss.provider";

@Module({
  imports: [SettingsModule, FetchersModule],
  controllers: [ProvidersController],
  providers: [WeRssProvider, RssProvider],
  exports: [WeRssProvider, RssProvider],
})
export class ProvidersModule {}

