import { Module } from "@nestjs/common";
import { ProvidersModule } from "../providers/providers.module";
import { IngestionModule } from "../ingestion/ingestion.module";
import { SourcesController } from "./sources.controller";
import { SourcesService } from "./sources.service";

@Module({
  imports: [ProvidersModule, IngestionModule],
  controllers: [SourcesController],
  providers: [SourcesService],
  exports: [SourcesService],
})
export class SourcesModule {}
