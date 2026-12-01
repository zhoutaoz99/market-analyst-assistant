import { Module } from "@nestjs/common";
import { SettingsModule } from "../settings/settings.module";
import { TenantsModule } from "../tenants/tenants.module";
import { AuthController } from "./auth.controller";
import { RolesGuard, SessionAuthGuard } from "./auth.guards";
import { AuthRateLimiter } from "./auth.rate-limiter";
import { AuthService } from "./auth.service";
import { OidcSettingsController } from "./oidc-settings.controller";
import { OidcService } from "./oidc.service";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";

@Module({
  imports: [SettingsModule, TenantsModule],
  controllers: [AuthController, UsersController, OidcSettingsController],
  providers: [
    AuthRateLimiter,
    AuthService,
    OidcService,
    UsersService,
    SessionAuthGuard,
    RolesGuard,
  ],
  exports: [AuthService, OidcService, SessionAuthGuard, RolesGuard],
})
export class AuthModule {}
