import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { MicrosoftMailController } from "./microsoft-mail.controller";
import { SettingsModule } from "./settings.module";

@Module({
  imports: [SettingsModule, AuthModule],
  controllers: [MicrosoftMailController],
})
export class MicrosoftMailModule {}
