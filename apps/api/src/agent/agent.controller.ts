import { Body, Controller, Delete, Get, HttpException, Param, Patch, Post, Res } from "@nestjs/common";
import { CurrentTenant, CurrentUser, RequirePermissions } from "../auth/auth.decorators";
import { PublicUser } from "../auth/auth.types";
import { TenantRequestContext } from "../tenants/tenant.types";
import { CreateAgentConversationDto, SendAgentMessageDto } from "./agent.dto";
import { AgentActorScope, AgentProgressEvent, AgentService } from "./agent.service";

interface StreamResponse {
  writableEnded: boolean;
  status(code: number): StreamResponse;
  setHeader(name: string, value: string): void;
  setTimeout?(msecs: number): unknown;
  flushHeaders(): void;
  on(event: string, listener: () => void): unknown;
  write(chunk: string): unknown;
  end(): unknown;
}

function toScope(tenant: TenantRequestContext, user: PublicUser): AgentActorScope {
  return {
    tenantId: tenant.tenantId,
    userId: user.id,
    canWriteReports: tenant.permissions.includes("reports:write"),
  };
}

@RequirePermissions("agent:use")
@Controller("agent/conversations")
export class AgentController {
  constructor(private readonly agent: AgentService) {}

  @Get()
  list(@CurrentTenant() tenant: TenantRequestContext, @CurrentUser() user: PublicUser) {
    return this.agent.listConversations(toScope(tenant, user));
  }

  @Post()
  create(
    @CurrentTenant() tenant: TenantRequestContext,
    @CurrentUser() user: PublicUser,
    @Body() dto: CreateAgentConversationDto,
  ) {
    return this.agent.createConversation(toScope(tenant, user), dto.title);
  }

  @Get(":id")
  get(
    @CurrentTenant() tenant: TenantRequestContext,
    @CurrentUser() user: PublicUser,
    @Param("id") id: string,
  ) {
    return this.agent.getConversation(toScope(tenant, user), id);
  }

  @Delete(":id")
  delete(
    @CurrentTenant() tenant: TenantRequestContext,
    @CurrentUser() user: PublicUser,
    @Param("id") id: string,
  ) {
    return this.agent.deleteConversation(toScope(tenant, user), id);
  }

  @Post(":id/abort")
  abort(
    @CurrentTenant() tenant: TenantRequestContext,
    @CurrentUser() user: PublicUser,
    @Param("id") id: string,
  ) {
    return this.agent.abortConversation(toScope(tenant, user), id);
  }

  @Post(":id/messages")
  send(
    @CurrentTenant() tenant: TenantRequestContext,
    @CurrentUser() user: PublicUser,
    @Param("id") id: string,
    @Body() dto: SendAgentMessageDto,
  ) {
    return this.agent.sendMessage(toScope(tenant, user), id, dto.content);
  }

  @Post(":id/messages/stream")
  stream(
    @CurrentTenant() tenant: TenantRequestContext,
    @CurrentUser() user: PublicUser,
    @Param("id") id: string,
    @Body() dto: SendAgentMessageDto,
    @Res() response: StreamResponse,
  ) {
    return streamResponse(response, (emit) =>
      this.agent.sendMessage(toScope(tenant, user), id, dto.content, emit),
    );
  }

  @Post(":id/messages/:messageId/retry")
  retry(
    @CurrentTenant() tenant: TenantRequestContext,
    @CurrentUser() user: PublicUser,
    @Param("id") id: string,
    @Param("messageId") messageId: string,
  ) {
    return this.agent.retryMessage(toScope(tenant, user), id, messageId);
  }

  @Post(":id/messages/:messageId/retry/stream")
  retryStream(
    @CurrentTenant() tenant: TenantRequestContext,
    @CurrentUser() user: PublicUser,
    @Param("id") id: string,
    @Param("messageId") messageId: string,
    @Res() response: StreamResponse,
  ) {
    return streamResponse(response, (emit) =>
      this.agent.retryMessage(toScope(tenant, user), id, messageId, emit),
    );
  }

  @Patch(":id/messages/:messageId")
  edit(
    @CurrentTenant() tenant: TenantRequestContext,
    @CurrentUser() user: PublicUser,
    @Param("id") id: string,
    @Param("messageId") messageId: string,
    @Body() dto: SendAgentMessageDto,
  ) {
    return this.agent.editMessage(toScope(tenant, user), id, messageId, dto.content);
  }

  @Patch(":id/messages/:messageId/stream")
  editStream(
    @CurrentTenant() tenant: TenantRequestContext,
    @CurrentUser() user: PublicUser,
    @Param("id") id: string,
    @Param("messageId") messageId: string,
    @Body() dto: SendAgentMessageDto,
    @Res() response: StreamResponse,
  ) {
    return streamResponse(response, (emit) =>
      this.agent.editMessage(toScope(tenant, user), id, messageId, dto.content, emit),
    );
  }
}

async function streamResponse(
  response: StreamResponse,
  action: (emit: (event: AgentProgressEvent) => void) => Promise<unknown>,
) {
  response.setTimeout?.(0);
  response.status(200);
  response.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  response.setHeader("Cache-Control", "no-cache, no-transform");
  response.setHeader("Connection", "keep-alive");
  response.setHeader("X-Accel-Buffering", "no");
  response.flushHeaders();
  let closed = false;
  response.on("close", () => { closed = true; });
  const write = (event: unknown) => {
    if (!closed && !response.writableEnded) response.write(`${JSON.stringify(event)}\n`);
  };
  write({ type: "connected" });
  const heartbeat = setInterval(() => {
    write({ type: "ping" });
  }, 25_000);
  heartbeat.unref?.();
  try {
    const conversation = await action(write);
    write({ type: "done", conversation });
  } catch (error) {
    write({ type: "error", message: errorMessage(error) });
  } finally {
    clearInterval(heartbeat);
    if (!response.writableEnded) response.end();
  }
}

function errorMessage(error: unknown) {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body === "string") return body;
    if (body && typeof body === "object" && "message" in body) {
      const message = (body as { message?: string | string[] }).message;
      return Array.isArray(message) ? message.join("；") : message || error.message;
    }
  }
  return error instanceof Error ? error.message : String(error);
}
