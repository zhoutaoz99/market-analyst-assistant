import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsHexColor,
  IsIn,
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

export class AdminListSourceDocumentsDto {
  @IsString()
  @IsNotEmpty()
  tenantId!: string;

  @IsOptional()
  @IsString()
  sourceId?: string;

  @IsOptional()
  @IsString()
  source_id?: string;

  @IsOptional()
  @IsString()
  groupId?: string;

  @IsOptional()
  @IsString()
  group_id?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(["pending", "ready", "failed"])
  summary_status?: "pending" | "ready" | "failed";

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 30;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset = 0;
}
