import { Module } from "@nestjs/common";
import { SettingsModule } from "../settings/settings.module";
import { InvitationsController } from "./invitations.controller";
import { TenantsController } from "./tenants.controller";
import { PermissionsGuard, TenantContextGuard } from "./tenants.guards";
import { TenantsService } from "./tenants.service";

@Module({
  imports: [SettingsModule],
  controllers: [TenantsController, InvitationsController],
  providers: [TenantsService, TenantContextGuard, PermissionsGuard],
  exports: [TenantsService, TenantContextGuard, PermissionsGuard],
})
export class TenantsModule {}
