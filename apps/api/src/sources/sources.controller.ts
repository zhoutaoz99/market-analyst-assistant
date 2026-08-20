import { BadGatewayException, Body, Controller, Delete, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { ProviderError } from "../providers/provider.types";
import { CreateGroupDto, CreateSourceDto, UpdateGroupDto, UpdateSourceDto } from "./sources.dto";
import { SourcesService } from "./sources.service";

@Controller()
export class SourcesController {
  constructor(private readonly sources: SourcesService) {}

  @Get("groups")
  listGroups() {
    return this.sources.listGroups();
  }

  @Post("groups")
  createGroup(@Body() dto: CreateGroupDto) {
    return this.sources.createGroup(dto);
  }

  @Patch("groups/:id")
  updateGroup(@Param("id") id: string, @Body() dto: UpdateGroupDto) {
    return this.sources.updateGroup(id, dto);
  }

  @Delete("groups/:id")
  deleteGroup(@Param("id") id: string) {
    return this.sources.deleteGroup(id);
  }

  @Get("sources")
  listSources(@Query("group_id") groupId?: string) {
    return this.sources.listSources(groupId);
  }

  @Post("sources")
  async createSource(@Body() dto: CreateSourceDto) {
    try {
      return await this.sources.createSource(dto);
    } catch (error) {
      if (error instanceof ProviderError) throw new BadGatewayException(error.message);
      throw error;
    }
  }

  @Patch("sources/:id")
  updateSource(@Param("id") id: string, @Body() dto: UpdateSourceDto) {
    return this.sources.updateSource(id, dto);
  }

  @Delete("sources/:id")
  archiveSource(@Param("id") id: string) {
    return this.sources.archiveSource(id);
  }
}
