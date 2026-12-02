import { Module } from "@nestjs/common";
import { DocumentsModule } from "../documents/documents.module";
import { ServiceTokensModule } from "../service-tokens/service-tokens.module";
import { McpAuditService } from "./mcp-audit.service";
import { McpAuthGuard } from "./mcp-auth.guard";
import { McpController } from "./mcp.controller";
import { McpRateLimiter } from "./mcp.rate-limit";
import { McpService } from "./mcp.service";

@Module({
  imports: [ServiceTokensModule, DocumentsModule],
  controllers: [McpController],
  providers: [McpAuditService, McpRateLimiter, McpAuthGuard, McpService],
  exports: [McpService, McpAuditService],
})
export class McpModule {}
