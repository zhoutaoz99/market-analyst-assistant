import { Module } from "@nestjs/common";
import { ProvidersModule } from "../providers/providers.module";
import { IngestionController } from "./ingestion.controller";
import { IngestionScheduler } from "./ingestion.scheduler";
import { IngestionService } from "./ingestion.service";

@Module({
  imports: [ProvidersModule],
  controllers: [IngestionController],
  providers: [IngestionService, IngestionScheduler],
  exports: [IngestionService],
})
export class IngestionModule {}

