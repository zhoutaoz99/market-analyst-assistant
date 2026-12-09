import { IsArray, IsOptional, IsString } from "class-validator";

export class CreateServiceTokenDto {
  @IsString()
  name!: string;

  @IsArray()
  scopes!: unknown[];

  @IsOptional()
  expiresInDays?: unknown;
}

export class AdminCreateServiceTokenDto extends CreateServiceTokenDto {
  @IsOptional()
  @IsString()
  tenantId?: string;

  @IsOptional()
  @IsString()
  userId?: string;
}

export class UpdateServiceTokenScopesDto {
  @IsArray()
  scopes!: unknown[];
}
