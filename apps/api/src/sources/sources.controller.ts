import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ProviderError } from "../providers/provider.types";
import {
  CreateGroupDto,
  CreateMp2RssSourceDto,
  SyncMp2RssSubscriptionsDto,
  UpdateGroupDto,
  UpdateSourceDto,
} from "./sources.dto";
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

  @Post("sources/mp2rss")
  async createMp2RssSource(@Body() dto: CreateMp2RssSourceDto) {
    try {
      return await this.sources.createMp2RssSource(dto);
    } catch (error) {
      throw mapProviderHttpError(error);
    }
  }

  @Post("sources/mp2rss/sync-subscriptions")
  async syncMp2RssSubscriptions(@Body() dto: SyncMp2RssSubscriptionsDto) {
    try {
      return await this.sources.syncMp2RssSubscriptions(dto);
    } catch (error) {
      throw mapProviderHttpError(error);
    }
  }

  @Patch("sources/:id")
  updateSource(@Param("id") id: string, @Body() dto: UpdateSourceDto) {
    return this.sources.updateSource(id, dto);
  }

  @Delete("sources/:id")
  async deleteSource(@Param("id") id: string) {
    try {
      return await this.sources.deleteSource(id);
    } catch (error) {
      throw mapProviderHttpError(error);
    }
  }
}

function mapProviderHttpError(error: unknown) {
  if (error instanceof ProviderError) {
    if (error.kind === "invalid_response" && (!error.status || error.status === 400 || error.status === 404)) {
      return new BadRequestException(error.message);
    }
    return new BadGatewayException(error.message);
  }
  return error;
}
