import { Module } from "@nestjs/common";
import { FetchersModule } from "../fetchers/fetchers.module";
import { ProvidersController } from "./providers.controller";
import { RssProvider } from "./rss.provider";

@Module({
  imports: [FetchersModule],
  controllers: [ProvidersController],
  providers: [RssProvider],
  exports: [RssProvider],
})
export class ProvidersModule {}

