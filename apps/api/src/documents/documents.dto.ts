import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
} from "class-validator";

export class ImportWechatDocumentDto {
  @IsUrl({ protocols: ["https"], require_protocol: true })
  url!: string;
}

export class ImportWechatDocumentsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUrl({ protocols: ["https"], require_protocol: true }, { each: true })
  urls!: string[];
}

export class ListDocumentsDto {
  @IsOptional() @IsString() source_id?: string;
  @IsOptional() @IsString() group_id?: string;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsIn(["pending", "ready", "failed"]) summary_status?: "pending" | "ready" | "failed";
  @IsOptional() @IsDateString() published_after?: string;
  @IsOptional() @IsDateString() published_before?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit = 30;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset = 0;
}

export class ListTimelineDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 30;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset = 0;
}
