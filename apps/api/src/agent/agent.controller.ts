import { Body, Controller, Delete, Get, Param, Post } from "@nestjs/common";
import { AgentService } from "./agent.service";
import { CreateAgentConversationDto, SendAgentMessageDto } from "./agent.dto";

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
}
