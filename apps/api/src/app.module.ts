import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ScheduleModule } from "@nestjs/schedule";
import { AgentModule } from "./agent/agent.module";
import { RolesGuard, SessionAuthGuard } from "./auth/auth.guards";
import { AuthModule } from "./auth/auth.module";
import { DashboardModule } from "./dashboard/dashboard.module";
import { DataModule } from "./data/data.module";
import { DocumentsModule } from "./documents/documents.module";
import { HealthController } from "./health.controller";
import { IngestionModule } from "./ingestion/ingestion.module";
import { ProvidersModule } from "./providers/providers.module";
import { ReportsModule } from "./reports/reports.module";
import { SettingsModule } from "./settings/settings.module";
import { SourcesModule } from "./sources/sources.module";

@Module({
  imports: [
    ScheduleModule.forRoot(),
    DataModule,
    SettingsModule,
    AuthModule,
    ProvidersModule,
    SourcesModule,
    DocumentsModule,
    IngestionModule,
    DashboardModule,
    ReportsModule,
    AgentModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: SessionAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
