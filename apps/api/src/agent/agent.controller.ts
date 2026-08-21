import { Body, Controller, Delete, Get, HttpException, Param, Patch, Post, Res } from "@nestjs/common";
import { AgentProgressEvent, AgentService } from "./agent.service";
import { CreateAgentConversationDto, SendAgentMessageDto } from "./agent.dto";

interface StreamResponse {
  writableEnded: boolean;
  status(code: number): StreamResponse;
  setHeader(name: string, value: string): void;
  flushHeaders(): void;
  on(event: string, listener: () => void): unknown;
  write(chunk: string): unknown;
  end(): unknown;
}

@Controller("agent/conversations")
export class AgentController {
  constructor(private readonly agent: AgentService) {}

  @Get()
  list() { return this.agent.listConversations(); }

  @Post()
  create(@Body() dto: CreateAgentConversationDto) { return this.agent.createConversation(dto.title); }

  @Get(":id")
  get(@Param("id") id: string) { return this.agent.getConversation(id); }

  @Delete(":id")
  delete(@Param("id") id: string) { return this.agent.deleteConversation(id); }

  @Post(":id/messages")
  send(@Param("id") id: string, @Body() dto: SendAgentMessageDto) {
    return this.agent.sendMessage(id, dto.content);
  }

  @Post(":id/messages/stream")
  stream(
    @Param("id") id: string,
    @Body() dto: SendAgentMessageDto,
    @Res() response: StreamResponse,
  ) {
    return streamResponse(response, (emit) => this.agent.sendMessage(id, dto.content, emit));
  }

  @Post(":id/messages/:messageId/retry")
  retry(@Param("id") id: string, @Param("messageId") messageId: string) {
    return this.agent.retryMessage(id, messageId);
  }

  @Post(":id/messages/:messageId/retry/stream")
  retryStream(
    @Param("id") id: string,
    @Param("messageId") messageId: string,
    @Res() response: StreamResponse,
  ) {
    return streamResponse(response, (emit) => this.agent.retryMessage(id, messageId, emit));
  }

  @Patch(":id/messages/:messageId")
  edit(
    @Param("id") id: string,
    @Param("messageId") messageId: string,
    @Body() dto: SendAgentMessageDto,
  ) {
    return this.agent.editMessage(id, messageId, dto.content);
  }

  @Patch(":id/messages/:messageId/stream")
  editStream(
    @Param("id") id: string,
    @Param("messageId") messageId: string,
    @Body() dto: SendAgentMessageDto,
    @Res() response: StreamResponse,
  ) {
    return streamResponse(response, (emit) => this.agent.editMessage(id, messageId, dto.content, emit));
  }
}

async function streamResponse(
  response: StreamResponse,
  action: (emit: (event: AgentProgressEvent) => void) => Promise<unknown>,
) {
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
  try {
    const conversation = await action(write);
    write({ type: "done", conversation });
  } catch (error) {
    write({ type: "error", message: errorMessage(error) });
  } finally {
    if (!response.writableEnded) response.end();
  }
}

function errorMessage(error: unknown) {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body === "string") return body;
    const message = (body as { message?: string | string[] }).message;
    return Array.isArray(message) ? message.join("；") : message || error.message;
  }
  return error instanceof Error ? error.message : String(error);
}
