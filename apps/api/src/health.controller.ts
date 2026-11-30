import { Controller, Get } from "@nestjs/common";
import { Public } from "./auth/auth.decorators";
import { PostgresService } from "./data/postgres.service";

@Controller("health")
export class HealthController {
  constructor(private readonly db: PostgresService) {}

  @Public()
  @Get()
  async health() {
    await this.db.query("SELECT 1");
    return { status: "ok", service: "market-analyst-api", time: new Date().toISOString() };
  }
}

