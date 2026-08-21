import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";

export class CreateAgentConversationDto {
  @IsOptional() @IsString() @MaxLength(120) title?: string;
}

export class SendAgentMessageDto {
  @IsString() @MinLength(1) @MaxLength(12000) content!: string;
}
