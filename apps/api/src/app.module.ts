import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ScheduleModule } from "@nestjs/schedule";
import { AgentModule } from "./agent/agent.module";
import { AuditModule } from "./auth/audit.module";
import { RolesGuard, SessionAuthGuard } from "./auth/auth.guards";
import { AuthModule } from "./auth/auth.module";
import { DashboardModule } from "./dashboard/dashboard.module";
import { DataModule } from "./data/data.module";
import { DocumentsModule } from "./documents/documents.module";
import { HealthController } from "./health.controller";
import { IngestionModule } from "./ingestion/ingestion.module";
import { McpModule } from "./mcp/mcp.module";
import { ProvidersModule } from "./providers/providers.module";
import { ReportsModule } from "./reports/reports.module";
import { ServiceTokensModule } from "./service-tokens/service-tokens.module";
import { MicrosoftMailModule } from "./settings/microsoft-mail.module";
import { SettingsModule } from "./settings/settings.module";
import { SourcesModule } from "./sources/sources.module";
import { PermissionsGuard, TenantContextGuard } from "./tenants/tenants.guards";
import { TenantsModule } from "./tenants/tenants.module";

@Module({
  imports: [
    ScheduleModule.forRoot(),
    DataModule,
    AuditModule,
    SettingsModule,
    TenantsModule,
    AuthModule,
    MicrosoftMailModule,
    ServiceTokensModule,
    ProvidersModule,
    SourcesModule,
    DocumentsModule,
    IngestionModule,
    McpModule,
    DashboardModule,
    ReportsModule,
    AgentModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: SessionAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: TenantContextGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
