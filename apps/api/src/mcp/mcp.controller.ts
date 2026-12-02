import type { IncomingMessage, ServerResponse } from "node:http";
import {
  Controller,
  Delete,
  Get,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Public } from "../auth/auth.decorators";
import { McpAuditService } from "./mcp-audit.service";
import { McpAuthGuard, RequestWithMcpAuth } from "./mcp-auth.guard";
import { McpRateLimiter } from "./mcp.rate-limit";
import { McpService } from "./mcp.service";
import { MCP_TOOL_BY_NAME } from "./mcp-tools";

type ExpressResponse = ServerResponse & {
  status: (code: number) => ExpressResponse;
  json: (body: unknown) => void;
  setHeader: (name: string, value: string) => void;
};

type ExpressRequest = IncomingMessage & Omit<RequestWithMcpAuth, "auth">;

@Public()
@UseGuards(McpAuthGuard)
@Controller("mcp")
export class McpController {
  constructor(
    private readonly mcpService: McpService,
    private readonly rateLimiter: McpRateLimiter,
    private readonly mcpAudit: McpAuditService,
  ) {}

  @Post()
  async handlePost(
    @Req() req: ExpressRequest,
    @Res() res: ExpressResponse,
  ) {
    const auth = req.mcpAuth!;
    const body = req.body;

    if (Array.isArray(body)) {
      res.status(HttpStatus.BAD_REQUEST).json({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: "Batch JSON-RPC requests are not supported",
        },
      });
      return;
    }

    // Pre-check scope & per-tool rate limit for tools/call so HTTP 403 / 429 semantics match spec §9.1
    if (
      body
      && typeof body === "object"
      && (body as { method?: unknown }).method === "tools/call"
    ) {
      const params = (body as { params?: unknown }).params;
      const toolName = params && typeof params === "object" && typeof (params as { name?: unknown }).name === "string"
        ? (params as { name: string }).name
        : "";
      const spec = MCP_TOOL_BY_NAME.get(toolName);
      if (spec && !auth.scopes.includes(spec.requiredScope)) {
        this.mcpAudit.recordAsync({
          tokenId: auth.tokenId,
          tenantId: auth.tenantId,
          toolName,
          status: "denied",
          errorCode: "AUTH_SCOPE_DENIED",
          durationMs: 0,
          requestId: auth.requestId,
        });
        res.status(HttpStatus.FORBIDDEN).json({
          error_code: "AUTH_SCOPE_DENIED",
          message: "当前服务令牌缺少调用该工具所需的权限",
          retryable: false,
        });
        return;
      }
      if (!spec && toolName) {
        // Hide whether an unpermitted/unknown tool exists when token lacks all scopes
        if (auth.scopes.length === 0) {
          res.status(HttpStatus.FORBIDDEN).json({
            error_code: "AUTH_SCOPE_DENIED",
            message: "当前服务令牌缺少调用该工具所需的权限",
            retryable: false,
          });
          return;
        }
      }
      if (spec) {
        const toolRate = this.rateLimiter.checkTool(auth.tokenId, toolName);
        if (!toolRate.allowed) {
          this.mcpAudit.recordAsync({
            tokenId: auth.tokenId,
            tenantId: auth.tenantId,
            toolName,
            status: "rate_limited",
            errorCode: "RATE_LIMITED",
            durationMs: 0,
            requestId: auth.requestId,
          });
          res.setHeader("Retry-After", String(toolRate.retryAfterSec));
          res.status(HttpStatus.TOO_MANY_REQUESTS).json({
            error_code: "RATE_LIMITED",
            message: `工具 ${toolName} 触发速率限制，请稍后重试`,
            retryable: true,
          });
          return;
        }
      }
    }

    const server = new Server(
      { name: "market-analyst", version: "0.1.0" },
      { capabilities: { tools: { listChanged: false } } },
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: this.mcpService.listPermittedTools(auth),
    }));

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      return this.mcpService.callTool(
        request.params.name,
        request.params.arguments ?? {},
        auth,
        { skipRateLimitCheck: true },
      );
    });

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } finally {
      await transport.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }
  }

  @Get()
  handleGet(@Res() res: ExpressResponse) {
    res.setHeader("Allow", "POST");
    res.status(HttpStatus.METHOD_NOT_ALLOWED).json({
      error_code: "METHOD_NOT_ALLOWED",
      message: "Stateless MCP endpoint only accepts POST requests",
    });
  }

  @Delete()
  handleDelete(@Res() res: ExpressResponse) {
    res.setHeader("Allow", "POST");
    res.status(HttpStatus.METHOD_NOT_ALLOWED).json({
      error_code: "METHOD_NOT_ALLOWED",
      message: "Stateless MCP endpoint does not support DELETE sessions",
    });
  }
}
