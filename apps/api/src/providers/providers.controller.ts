import { Controller, Get, Query } from "@nestjs/common";
import { WeRssProvider } from "./werss.provider";

@Controller("providers")
export class ProvidersController {
  constructor(private readonly werss: WeRssProvider) {}

  @Get("werss/capabilities")
  capabilities() {
    return this.werss.capabilities();
  }

  @Get("werss/health")
  health() {
    return this.werss.healthCheck();
  }

  @Get("werss/search")
  search(@Query("q") query = "") {
    return query.trim() ? this.werss.resolveSource(query.trim()) : [];
  }
}

