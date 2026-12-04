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
import { CurrentTenantId, CurrentUser, RequirePermissions } from "../auth/auth.decorators";
import { PublicUser } from "../auth/auth.types";
import { ProviderError } from "../providers/provider.types";
import {
  BatchDeleteSourcesDto,
  BatchResetSourcesDto,
  CreateGroupDto,
  CreateMp2RssSourceDto,
  CreateWebSourceDto,
  ResetSourceDto,
  SyncMp2RssSubscriptionsDto,
  UpdateGroupDto,
  UpdateSourceDto,
} from "./sources.dto";
import { SourcesService } from "./sources.service";

@Controller()
export class SourcesController {
  constructor(private readonly sources: SourcesService) {}

  @RequirePermissions("sources:read")
  @Get("groups")
  listGroups(@CurrentTenantId() tenantId: string) {
    return this.sources.listGroups(tenantId);
  }

  @RequirePermissions("sources:write")
  @Post("groups")
  createGroup(@CurrentTenantId() tenantId: string, @Body() dto: CreateGroupDto) {
    return this.sources.createGroup(tenantId, dto);
  }

  @RequirePermissions("sources:write")
  @Patch("groups/:id")
  updateGroup(
    @CurrentTenantId() tenantId: string,
    @Param("id") id: string,
    @Body() dto: UpdateGroupDto,
  ) {
    return this.sources.updateGroup(tenantId, id, dto);
  }

  @RequirePermissions("sources:write")
  @Delete("groups/:id")
  deleteGroup(@CurrentTenantId() tenantId: string, @Param("id") id: string) {
    return this.sources.deleteGroup(tenantId, id);
  }

  @RequirePermissions("sources:read")
  @Get("sources")
  listSources(
    @CurrentTenantId() tenantId: string,
    @Query("group_id") groupId?: string,
  ) {
    return this.sources.listSources(tenantId, groupId);
  }

  @RequirePermissions("sources:write")
  @Post("sources/mp2rss")
  async createMp2RssSource(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: CreateMp2RssSourceDto,
  ) {
    try {
      return await this.sources.createMp2RssSource(tenantId, dto, actor?.id);
    } catch (error) {
      throw mapProviderHttpError(error);
    }
  }

  @RequirePermissions("sources:write")
  @Post("sources/web")
  createWebSource(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: CreateWebSourceDto,
  ) {
    return this.sources.createWebSource(tenantId, dto, actor?.id);
  }

  @RequirePermissions("sources:write")
  @Post("sources/mp2rss/sync-subscriptions")
  async syncMp2RssSubscriptions(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: SyncMp2RssSubscriptionsDto,
  ) {
    try {
      return await this.sources.syncMp2RssSubscriptions(tenantId, dto, actor?.id);
    } catch (error) {
      throw mapProviderHttpError(error);
    }
  }

  @RequirePermissions("sources:write")
  @Post("sources/batch/reset")
  batchResetSources(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: BatchResetSourcesDto,
  ) {
    return this.sources.batchResetSources(tenantId, dto, actor?.id);
  }

  @RequirePermissions("sources:write")
  @Post("sources/batch/delete")
  batchDeleteSources(
    @CurrentTenantId() tenantId: string,
    @Body() dto: BatchDeleteSourcesDto,
  ) {
    return this.sources.batchDeleteSources(tenantId, dto);
  }

  @RequirePermissions("sources:write")
  @Patch("sources/:id")
  updateSource(
    @CurrentTenantId() tenantId: string,
    @Param("id") id: string,
    @Body() dto: UpdateSourceDto,
  ) {
    return this.sources.updateSource(tenantId, id, dto);
  }

  @RequirePermissions("sources:write")
  @Post("sources/:id/reset")
  resetSource(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Param("id") id: string,
    @Body() dto?: ResetSourceDto,
  ) {
    return this.sources.resetSource(tenantId, id, dto ?? {}, actor?.id);
  }

  @RequirePermissions("sources:write")
  @Delete("sources/:id")
  async deleteSource(
    @CurrentTenantId() tenantId: string,
    @Param("id") id: string,
  ) {
    try {
      return await this.sources.deleteSource(tenantId, id);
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
