import { BadGatewayException, Body, Controller, Param, Post, Query } from "@nestjs/common";
import { ProviderError } from "../providers/provider.types";
import { SyncHistoryDto } from "./ingestion.dto";
import { IngestionService } from "./ingestion.service";

@Controller("sources")
export class IngestionController {
  constructor(private readonly ingestion: IngestionService) {}

  @Post(":id/sync")
  async sync(@Param("id") id: string, @Query("refresh") refresh?: string) {
    try {
      return await this.ingestion.syncSource(id, refresh !== "false");
    } catch (error) {
      if (error instanceof ProviderError) throw new BadGatewayException(error.message);
      throw error;
    }
  }

  @Post(":id/history-sync")
  async syncHistory(@Param("id") id: string, @Body() dto: SyncHistoryDto) {
    try {
      return await this.ingestion.syncHistory(id, dto.range);
    } catch (error) {
      if (error instanceof ProviderError) throw new BadGatewayException(error.message);
      throw error;
    }
  }
}
