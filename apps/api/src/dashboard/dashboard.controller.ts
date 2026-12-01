import { Controller, Get } from "@nestjs/common";
import { CurrentTenantId, RequirePermissions } from "../auth/auth.decorators";
import { DashboardService } from "./dashboard.service";

@Controller("dashboard")
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @RequirePermissions("dashboard:read")
  @Get()
  get(@CurrentTenantId() tenantId: string) {
    return this.dashboard.get(tenantId);
  }
}
