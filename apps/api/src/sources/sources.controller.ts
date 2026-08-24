import { BadGatewayException, Body, Controller, Delete, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { ProviderError } from "../providers/provider.types";
import { IngestionService } from "../ingestion/ingestion.service";
import {
  CreateGroupDto,
  CreateRssSourceDto,
  UpdateGroupDto,
  UpdateRssBindingDto,
  UpdateSourceDto,
} from "./sources.dto";
import { SourcesService } from "./sources.service";

@Controller()
export class SourcesController {
  constructor(
    private readonly sources: SourcesService,
    private readonly ingestion: IngestionService,
  ) {}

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

  @Get("sources/rss")
  listRssSources() {
    return this.sources.listRssSources();
  }

  @Post("sources/rss")
  async createRssSource(@Body() dto: CreateRssSourceDto) {
    try {
      const source = await this.sources.createRssSource(dto);
      try {
        const initialSync = await this.ingestion.syncSource(source.id, true);
        return { ...source, initial_sync: initialSync };
      } catch (error) {
        return {
          ...source,
          initial_sync: {
            status: "failed",
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    } catch (error) {
      if (error instanceof ProviderError) throw new BadGatewayException(error.message);
      throw error;
    }
  }

  @Patch("sources/:id")
  updateSource(@Param("id") id: string, @Body() dto: UpdateSourceDto) {
    return this.sources.updateSource(id, dto);
  }

  @Patch("sources/:id/bindings/rss")
  async updateRssBinding(@Param("id") id: string, @Body() dto: UpdateRssBindingDto) {
    try {
      return await this.sources.updateRssBinding(id, dto);
    } catch (error) {
      if (error instanceof ProviderError) throw new BadGatewayException(error.message);
      throw error;
    }
  }

  @Delete("sources/:id")
  deleteSource(@Param("id") id: string) {
    return this.sources.deleteSource(id);
  }
}
