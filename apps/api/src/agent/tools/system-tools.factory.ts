import { Injectable } from "@nestjs/common";
import type { AgentTool } from "../kernel/pi-loader";
import { IntelBridgeRunContext } from "../workspace/intel-bridge.service";
import { createBashTool } from "./bash.tool";
import { ContainerSandboxService } from "./container-sandbox.service";
import { createEditTool } from "./edit.tool";
import { createGrepTool } from "./grep.tool";
import { createLsTool } from "./ls.tool";
import { createReadTool } from "./read.tool";
import { createWriteTool } from "./write.tool";

export interface SystemToolsFactoryOptions {
  runContext: IntelBridgeRunContext;
  includeReadOnlyHelpers?: boolean;
}

/**
 * Builds the minimal Pi-style system toolset scoped to a single conversation run's
 * isolated workspace and container sandbox.
 */
@Injectable()
export class SystemToolsFactory {
  constructor(private readonly containerSandbox: ContainerSandboxService) {}

  create(options: SystemToolsFactoryOptions): AgentTool[] {
    const { guard } = options.runContext;
    const coreTools: AgentTool[] = [
      createReadTool(guard),
      createWriteTool(guard),
      createEditTool(guard),
      createBashTool({
        runContext: options.runContext,
        containerSandbox: this.containerSandbox,
      }),
    ];

    if (options.includeReadOnlyHelpers !== false) {
      coreTools.push(createGrepTool(guard), createLsTool(guard));
    }

    return coreTools;
  }
}
