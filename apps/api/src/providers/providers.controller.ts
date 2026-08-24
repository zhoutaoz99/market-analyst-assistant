import { Controller, Get } from "@nestjs/common";
import { RssProvider } from "./rss.provider";

@Controller("providers")
export class ProvidersController {
  constructor(private readonly rss: RssProvider) {}

  @Get("rss/capabilities")
  capabilities() {
    return this.rss.capabilities();
  }

  @Get("rss/health")
  health() {
    return this.rss.healthCheck();
  }
}

