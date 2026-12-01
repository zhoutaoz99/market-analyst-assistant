import { BadGatewayException, Body, Controller, Param, Post, Query } from "@nestjs/common";
import { CurrentTenantId, RequirePermissions } from "../auth/auth.decorators";
import { ProviderError } from "../providers/provider.types";
import { SyncHistoryDto } from "./ingestion.dto";
import { IngestionService } from "./ingestion.service";

@Controller("sources")
export class IngestionController {
  constructor(private readonly ingestion: IngestionService) {}

  @RequirePermissions("sources:write")
  @Post(":id/sync")
  async sync(
    @CurrentTenantId() tenantId: string,
    @Param("id") id: string,
    @Query("refresh") refresh?: string,
  ) {
    await this.ingestion.assertTenantHasSource(tenantId, id);
    try {
      return await this.ingestion.syncSource(id, refresh !== "false");
    } catch (error) {
      if (error instanceof ProviderError) throw new BadGatewayException(error.message);
      throw error;
    }
  }

  @RequirePermissions("sources:write")
  @Post(":id/history-sync")
  async syncHistory(
    @CurrentTenantId() tenantId: string,
    @Param("id") id: string,
    @Body() dto: SyncHistoryDto,
  ) {
    await this.ingestion.assertTenantHasSource(tenantId, id);
    try {
      return await this.ingestion.syncHistory(id, dto.range);
    } catch (error) {
      if (error instanceof ProviderError) throw new BadGatewayException(error.message);
      throw error;
    }
  }
}
