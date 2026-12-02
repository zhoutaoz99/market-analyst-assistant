import { IsArray, IsOptional, IsString } from "class-validator";

export class CreateServiceTokenDto {
  @IsString()
  name!: string;

  @IsArray()
  scopes!: unknown[];

  @IsOptional()
  expiresInDays?: unknown;
}
