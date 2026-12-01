import { Injectable } from "@nestjs/common";
import type { AgentTool } from "../kernel/pi-loader";
import { IntelBridgeRunContext, IntelBridgeService } from "../workspace/intel-bridge.service";
import { AgentSandboxMode, createBashTool } from "./bash.tool";
import { createEditTool } from "./edit.tool";
import { createGrepTool } from "./grep.tool";
import { createLsTool } from "./ls.tool";
import { createReadTool } from "./read.tool";
import { createWriteTool } from "./write.tool";

export interface SystemToolsFactoryOptions {
  runContext: IntelBridgeRunContext;
  sandboxMode?: AgentSandboxMode;
  includeReadOnlyHelpers?: boolean;
}

/**
 * Builds the minimal Pi-style system toolset scoped to a single conversation run's
 * isolated workspace and multi-tenant Intel bridge.
 */
@Injectable()
export class SystemToolsFactory {
  constructor(private readonly bridge: IntelBridgeService) {}

  create(options: SystemToolsFactoryOptions): AgentTool[] {
    const { guard } = options.runContext;
    const coreTools: AgentTool[] = [
      createReadTool(guard),
      createWriteTool(guard),
      createEditTool(guard),
      createBashTool({
        bridge: this.bridge,
        runContext: options.runContext,
        sandboxMode: options.sandboxMode,
      }),
    ];

    if (options.includeReadOnlyHelpers !== false) {
      coreTools.push(createGrepTool(guard), createLsTool(guard));
    }

    return coreTools;
  }
}
