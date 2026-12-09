import { Module } from "@nestjs/common";
import { DocumentsModule } from "../documents/documents.module";
import { ProvidersModule } from "../providers/providers.module";
import { SettingsModule } from "../settings/settings.module";
import { AdminSourcesController } from "./admin-sources.controller";
import { AdminSourcesService } from "./admin-sources.service";
import { SourcesController } from "./sources.controller";
import { SourcesService } from "./sources.service";

@Module({
  imports: [ProvidersModule, SettingsModule, DocumentsModule],
  controllers: [SourcesController, AdminSourcesController],
  providers: [SourcesService, AdminSourcesService],
  exports: [SourcesService, AdminSourcesService],
})
export class SourcesModule {}
