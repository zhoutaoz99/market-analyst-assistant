import { Module } from "@nestjs/common";
import { LlmModule } from "../llm/llm.module";
import { ReportsModule } from "../reports/reports.module";
import { AgentController } from "./agent.controller";
import { AgentService } from "./agent.service";
import { PiAgentRunner } from "./kernel/pi-agent-runner";
import { SystemToolsFactory } from "./tools/system-tools.factory";
import { IntelBridgeService } from "./workspace/intel-bridge.service";
import { WorkspaceService } from "./workspace/workspace.service";

@Module({
  imports: [LlmModule, ReportsModule],
  controllers: [AgentController],
  providers: [
    PiAgentRunner,
    WorkspaceService,
    IntelBridgeService,
    SystemToolsFactory,
    AgentService,
  ],
})
export class AgentModule {}
