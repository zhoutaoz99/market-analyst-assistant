import { forwardRef, Module } from "@nestjs/common";
import { AgentModule } from "../agent/agent.module";
import { DocumentsModule } from "../documents/documents.module";
import { LlmModule } from "../llm/llm.module";
import { SettingsModule } from "../settings/settings.module";
import { DeliveryService } from "./delivery.service";
import { ReportsController } from "./reports.controller";
import { ReportsScheduler } from "./reports.scheduler";
import { ReportsService } from "./reports.service";

@Module({
  imports: [DocumentsModule, SettingsModule, LlmModule, forwardRef(() => AgentModule)],
  controllers: [ReportsController],
  providers: [DeliveryService, ReportsService, ReportsScheduler],
  exports: [ReportsService],
})
export class ReportsModule {}
