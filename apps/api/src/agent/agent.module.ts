import { Module } from "@nestjs/common";
import { LlmModule } from "../llm/llm.module";
import { ReportsModule } from "../reports/reports.module";
import { AgentController } from "./agent.controller";
import { AgentService } from "./agent.service";
import { AgentToolsService } from "./agent-tools.service";

@Module({
  imports: [LlmModule, ReportsModule],
  controllers: [AgentController],
  providers: [AgentService, AgentToolsService],
})
export class AgentModule {}
