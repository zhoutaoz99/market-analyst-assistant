import { Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { DataModule } from "./data/data.module";
import { SettingsModule } from "./settings/settings.module";
import { ProvidersModule } from "./providers/providers.module";
import { SourcesModule } from "./sources/sources.module";
import { DocumentsModule } from "./documents/documents.module";
import { IngestionModule } from "./ingestion/ingestion.module";
import { DashboardModule } from "./dashboard/dashboard.module";
import { HealthController } from "./health.controller";
import { ReportsModule } from "./reports/reports.module";

@Module({
  imports: [
    ScheduleModule.forRoot(),
    DataModule,
    SettingsModule,
    ProvidersModule,
    SourcesModule,
    DocumentsModule,
    IngestionModule,
    DashboardModule,
    ReportsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
