import { Module } from "@nestjs/common";
import { TenantsModule } from "../tenants/tenants.module";
import { AdminServiceTokensController } from "./admin-service-tokens.controller";
import { ServiceTokensController } from "./service-tokens.controller";
import { ServiceTokensService } from "./service-tokens.service";

@Module({
  imports: [TenantsModule],
  controllers: [ServiceTokensController, AdminServiceTokensController],
  providers: [ServiceTokensService],
  exports: [ServiceTokensService],
})
export class ServiceTokensModule {}
