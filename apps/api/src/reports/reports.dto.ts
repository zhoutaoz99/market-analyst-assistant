import { Type } from "class-transformer";
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, Min } from "class-validator";

export class CreateReportScheduleDto {
  @IsString() name!: string;
  @IsIn(["daily", "weekly"]) reportType!: "daily" | "weekly";
  @IsOptional() @IsArray() @IsString({ each: true }) groupIds?: string[];
  @IsOptional() @IsString() timezone?: string;
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) sendTime!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(7) weekDay?: number;
  @IsArray() @IsIn(["email", "webhook"], { each: true }) channels!: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) recipients?: string[];
  @IsOptional() @IsBoolean() enabled?: boolean;
}

export class UpdateReportScheduleDto extends CreateReportScheduleDto {}

export class GenerateReportDto {
  @IsIn(["daily", "weekly"]) reportType!: "daily" | "weekly";
  @IsOptional() @IsArray() @IsString({ each: true }) groupIds?: string[];
  @IsOptional() @IsBoolean() send?: boolean;
  @IsOptional() @IsArray() @IsIn(["email", "webhook"], { each: true }) channels?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) recipients?: string[];
}
