import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsHexColor,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
} from "class-validator";

export class CreateGroupDto {
  @IsString() name!: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsHexColor() color?: string;
}

export class UpdateGroupDto extends CreateGroupDto {}

export class CreateMp2RssSourceDto {
  @IsString() @IsNotEmpty() articleUrl!: string;
  @IsOptional() @IsString() groupId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) priority?: number;
}

export class CreateWebSourceDto {
  @IsString() @IsNotEmpty() siteUrl!: string;
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() groupId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(300) @Max(86400) pollIntervalSec?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) priority?: number;
}

export class SyncMp2RssSubscriptionsDto {
  @IsOptional() @IsString() groupId?: string;
}

export class UpdateSourceDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() groupId?: string | null;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) priority?: number;
}

export class ResetSourceDto {
  @IsOptional() @IsBoolean() resetProfile?: boolean;
}

export class BatchResetSourcesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  ids!: string[];

  @IsOptional()
  @IsBoolean()
  resetProfile?: boolean;
}

export class BatchDeleteSourcesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  ids!: string[];
}
