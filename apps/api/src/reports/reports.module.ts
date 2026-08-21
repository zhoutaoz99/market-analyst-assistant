import { Module } from "@nestjs/common";
import { DocumentsModule } from "../documents/documents.module";
import { LlmModule } from "../llm/llm.module";
import { SettingsModule } from "../settings/settings.module";
import { DeliveryService } from "./delivery.service";
import { ReportsController } from "./reports.controller";
import { ReportsScheduler } from "./reports.scheduler";
import { ReportsService } from "./reports.service";

@Module({
  imports: [DocumentsModule, SettingsModule, LlmModule],
  controllers: [ReportsController],
  providers: [DeliveryService, ReportsService, ReportsScheduler],
  exports: [ReportsService],
})
export class ReportsModule {}
