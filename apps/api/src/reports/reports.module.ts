import { Module } from "@nestjs/common";
import { DocumentsModule } from "../documents/documents.module";
import { SettingsModule } from "../settings/settings.module";
import { DeliveryService } from "./delivery.service";
import { LlmService } from "./llm.service";
import { ReportsController } from "./reports.controller";
import { ReportsScheduler } from "./reports.scheduler";
import { ReportsService } from "./reports.service";

@Module({
  imports: [DocumentsModule, SettingsModule],
  controllers: [ReportsController],
  providers: [DeliveryService, LlmService, ReportsService, ReportsScheduler],
})
export class ReportsModule {}
