import { Controller, Get, Post } from "@nestjs/common";
import { Roles, SkipTenantScope } from "../auth/auth.decorators";
import { Mp2RssProvider } from "./mp2rss.provider";

@SkipTenantScope()
@Controller()
export class ProvidersController {
  constructor(private readonly mp2rss: Mp2RssProvider) {}

  @Get("providers/mp2rss/capabilities")
  capabilities() {
    return this.mp2rss.capabilities();
  }

  @Get("providers/mp2rss/health")
  health() {
    return this.mp2rss.healthCheck();
  }

  @Roles("admin")
  @Post("settings/mp2rss/test")
  testSettings() {
    return this.mp2rss.healthCheck();
  }
}
