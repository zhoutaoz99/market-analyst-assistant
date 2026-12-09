import { Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from "class-validator";
import { MicrosoftMailCloud, OidcTokenAuthMethod, WeComSendMode } from "./settings.types";

export class UpdateLlmSettingsDto {
  @IsString() baseUrl!: string;
  @IsOptional() @IsString() apiKey?: string;
  @IsString() model!: string;
  @Type(() => Number) @IsNumber() @Min(0) @Max(2) temperature!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) maxDocuments!: number;
}

export class UpdateMp2RssSettingsDto {
  @IsString() baseUrl!: string;
  @IsOptional() @IsString() feedKey?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(300) @Max(86400) pollIntervalSec?: number;
}

export class UpdateMp2RssPollIntervalDto {
  @Type(() => Number) @IsInt() @Min(300) @Max(86400) pollIntervalSec!: number;
}

export class UpdateDeliverySettingsDto {
  @IsOptional() @IsString() webhookUrl?: string;
  @IsOptional() @IsString() webhookBearerToken?: string;
  @IsOptional() @IsString() wecomBotId?: string;
  @IsOptional() @IsString() wecomBotSecret?: string;
  @IsOptional() @IsString() wecomDefaultChatId?: string;
  @IsOptional() @IsIn(["file", "markdown"]) wecomSendMode?: WeComSendMode;
}

export class UpdateMicrosoftMailSettingsDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsIn(["global", "china"]) cloud?: MicrosoftMailCloud;
  @IsString() tenantId!: string;
  @IsString() clientId!: string;
  @IsOptional() @IsString() clientSecret?: string;
  @IsOptional() @IsString() secretExpiresOn?: string;
  @IsOptional() @IsString() redirectUri?: string;
  @IsOptional() @IsString() expectedSenderEmail?: string;
  @IsOptional() @IsBoolean() saveToSentItems?: boolean;
}

export class TestMicrosoftMailDto {
  @IsOptional() @IsString() to?: string;
}

export class PollWeComQrDto {
  @IsString() scode!: string;
}

export class TestWeComDeliveryDto {
  @IsOptional() @IsString() chatId?: string;
  @IsOptional() @IsIn(["file", "markdown"]) sendMode?: WeComSendMode;
}

export class UpdateOidcSettingsDto {
  @IsBoolean() enabled!: boolean;
  @IsString() issuer!: string;
  @IsString() clientId!: string;
  @IsOptional() @IsString() clientSecret?: string;
  @IsBoolean() isPublic!: boolean;
  @IsOptional()
  @IsIn(["client_secret_basic", "client_secret_post", "none"])
  tokenEndpointAuthMethod?: OidcTokenAuthMethod;
  @IsString() redirectUri!: string;
  @IsOptional() @IsString() postLogoutRedirectUri?: string;
  @IsString() scopes!: string;
  @IsBoolean() allowJit!: boolean;
  @IsBoolean() requireEmployeeNo!: boolean;
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  adminEmployeeNos?: string[];
  @IsBoolean() localLoginEnabled!: boolean;
  @Type(() => Number) @IsInt() @Min(1) @Max(24) sessionTtlHours!: number;
  @IsOptional() @IsString() buttonLabel?: string;
  @IsOptional() @IsBoolean() autoRedirect?: boolean;
}


