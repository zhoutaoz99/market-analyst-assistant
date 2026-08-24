import { Type } from "class-transformer";
import { IsBoolean, IsHexColor, IsInt, IsNotEmpty, IsOptional, IsString, Max, Min } from "class-validator";

export class CreateGroupDto {
  @IsString() name!: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsHexColor() color?: string;
}

export class UpdateGroupDto extends CreateGroupDto {}

export class CreateSourceDto {
  @IsString() name!: string;
  @IsString() providerSourceId!: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() avatarUrl?: string;
  @IsOptional() @IsString() groupId?: string;
  @IsOptional() @IsString() canonicalKey?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(300) @Max(86400) pollIntervalSec?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) priority?: number;
}

export class BindWeRssSourceDto {
  @IsString() @IsNotEmpty() providerSourceId!: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() avatarUrl?: string;
}

export class CreateRssSourceDto {
  @IsString() @IsNotEmpty() feedUrl!: string;
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() groupId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(300) @Max(86400) pollIntervalSec?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) priority?: number;
}

export class UpdateRssBindingDto {
  @IsString() @IsNotEmpty() feedUrl!: string;
}

export class UpdateSourceDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() groupId?: string | null;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(300) @Max(86400) pollIntervalSec?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) priority?: number;
}
