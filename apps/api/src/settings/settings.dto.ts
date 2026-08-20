import { Type } from "class-transformer";
import { IsBoolean, IsInt, IsNumber, IsOptional, IsString, IsUrl, Max, Min } from "class-validator";

export class UpdateWeRssSettingsDto {
  @IsString() baseUrl!: string;
  @IsString() apiBasePath!: string;
  @IsOptional() @IsString() accessKey?: string;
  @IsOptional() @IsString() secretKey?: string;
  @Type(() => Number) @IsInt() @Min(1000) @Max(120000) requestTimeoutMs!: number;
}

export class UpdateLlmSettingsDto {
  @IsString() baseUrl!: string;
  @IsOptional() @IsString() apiKey?: string;
  @IsString() model!: string;
  @Type(() => Number) @IsNumber() @Min(0) @Max(2) temperature!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) maxDocuments!: number;
}

export class UpdateDeliverySettingsDto {
  @IsString() smtpHost!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(65535) smtpPort!: number;
  @IsBoolean() smtpSecure!: boolean;
  @IsString() smtpUser!: string;
  @IsOptional() @IsString() smtpPassword?: string;
  @IsString() mailFrom!: string;
  @IsOptional() @IsString() webhookUrl?: string;
  @IsOptional() @IsString() webhookBearerToken?: string;
}

