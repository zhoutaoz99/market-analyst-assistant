import { Module } from "@nestjs/common";
import { DocumentsModule } from "../documents/documents.module";
import { ProvidersModule } from "../providers/providers.module";
import { SettingsModule } from "../settings/settings.module";
import { IngestionController } from "./ingestion.controller";
import { IngestionScheduler } from "./ingestion.scheduler";
import { IngestionService } from "./ingestion.service";

@Module({
  imports: [ProvidersModule, DocumentsModule, SettingsModule],
  controllers: [IngestionController],
  providers: [IngestionService, IngestionScheduler],
  exports: [IngestionService],
})
export class IngestionModule {}
