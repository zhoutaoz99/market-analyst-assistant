import { Module } from "@nestjs/common";
import { SettingsModule } from "../settings/settings.module";
import { AuthAuditService } from "./auth.audit.service";
import { AuthController } from "./auth.controller";
import { RolesGuard, SessionAuthGuard } from "./auth.guards";
import { AuthRateLimiter } from "./auth.rate-limiter";
import { AuthService } from "./auth.service";
import { OidcSettingsController } from "./oidc-settings.controller";
import { OidcService } from "./oidc.service";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";

@Module({
  imports: [SettingsModule],
  controllers: [AuthController, UsersController, OidcSettingsController],
  providers: [
    AuthAuditService,
    AuthRateLimiter,
    AuthService,
    OidcService,
    UsersService,
    SessionAuthGuard,
    RolesGuard,
  ],
  exports: [AuthService, OidcService, AuthAuditService, SessionAuthGuard, RolesGuard],
})
export class AuthModule {}
