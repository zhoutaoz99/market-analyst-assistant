import { BadGatewayException, Controller, Get, Query } from "@nestjs/common";
import { WeRssProvider } from "./werss.provider";
import { ProviderError } from "./provider.types";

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
    if (!query.trim()) return [];
    return this.werss.resolveSource(query.trim()).catch((error: unknown) => {
      if (error instanceof ProviderError) throw new BadGatewayException(error.message);
      throw error;
    });
  }
}

