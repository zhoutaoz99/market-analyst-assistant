import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import { firstHeaderValue } from "../auth/auth.crypto";
import { RequestWithAuth } from "../auth/auth.types";
import { createId } from "../common/id";
import { ServiceTokensService } from "../service-tokens/service-tokens.service";
import { McpAuthContext } from "../service-tokens/service-tokens.types";
import { McpRateLimiter } from "./mcp.rate-limit";

export interface RequestWithMcpAuth extends RequestWithAuth {
  mcpAuth?: McpAuthContext;
  body?: unknown;
}

function extractClientIp(req: RequestWithMcpAuth): string | null {
  const forwarded = firstHeaderValue(req.headers["x-forwarded-for"]).split(",")[0]?.trim();
  return forwarded || req.ip || req.socket?.remoteAddress || null;
}

@Injectable()
export class McpAuthGuard implements CanActivate {
  private readonly logger = new Logger(McpAuthGuard.name);

  constructor(
    private readonly serviceTokens: ServiceTokensService,
    private readonly rateLimiter: McpRateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<RequestWithMcpAuth>();
    const res = http.getResponse<{ setHeader?: (name: string, value: string) => void }>();
    const ipAddress = extractClientIp(req);

    const ipCheck = this.rateLimiter.checkAuthFailureIp(ipAddress);
    if (!ipCheck.allowed) {
      res?.setHeader?.("Retry-After", String(ipCheck.retryAfterSec));
      throw new HttpException(
        {
          error_code: "RATE_LIMITED",
          message: "认证失败次数过多，请稍后重试",
          retryable: true,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const authHeader = firstHeaderValue(req.headers.authorization).trim();
    if (!authHeader || !/^Bearer\s+/i.test(authHeader)) {
      this.rateLimiter.recordAuthFailureIp(ipAddress);
      throw new UnauthorizedException({
        error_code: "AUTH_MISSING_TOKEN",
        message: "缺少有效的 Authorization: Bearer 令牌",
        retryable: false,
      });
    }

    const rawToken = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!rawToken) {
      this.rateLimiter.recordAuthFailureIp(ipAddress);
      throw new UnauthorizedException({
        error_code: "AUTH_MISSING_TOKEN",
        message: "缺少有效的 Authorization: Bearer 令牌",
        retryable: false,
      });
    }

    const authResult = await this.serviceTokens.authenticateBearerToken(rawToken);
    if (!authResult.ok) {
      if (authResult.reason === "tenant_disabled") {
        this.logger.warn(
          `MCP auth rejected (tenant_disabled): token=${authResult.tokenId ?? "-"} tenant=${authResult.tenantId ?? "-"} ip=${ipAddress ?? "-"}`,
        );
        throw new ForbiddenException({
          error_code: "AUTH_TENANT_DISABLED",
          message: "所属工作空间已停用",
          retryable: false,
        });
      }
      this.logger.warn(
        `MCP auth failed (${authResult.reason}): token=${authResult.tokenId ?? "-"} ip=${ipAddress ?? "-"}`,
      );
      this.rateLimiter.recordAuthFailureIp(ipAddress);
      throw new UnauthorizedException({
        error_code: "AUTH_INVALID_TOKEN",
        message: "服务令牌无效",
        retryable: false,
      });
    }

    const rateCheck = this.rateLimiter.checkTokenGlobal(authResult.tokenId);
    if (!rateCheck.allowed) {
      res?.setHeader?.("Retry-After", String(rateCheck.retryAfterSec));
      throw new HttpException(
        {
          error_code: "RATE_LIMITED",
          message: "请求超出令牌速率限制，请稍后重试",
          retryable: true,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const headerRequestId = firstHeaderValue(req.headers["x-request-id"]).trim();
    req.mcpAuth = {
      tokenId: authResult.tokenId,
      tenantId: authResult.tenantId,
      scopes: authResult.scopes,
      requestId: headerRequestId || createId("req"),
      ipAddress,
    };
    return true;
  }
}
