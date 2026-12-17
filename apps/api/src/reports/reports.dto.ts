import { Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { ReportPromptMode } from "./report-prompt-templates";
import {
  REPORT_PERIOD_SCOPES,
  REPORT_SYSTEM_PROMPT_MAX_LENGTH,
  REPORT_TYPES,
  ReportPeriodScope,
  ReportType,
} from "./reports.types";

export class ReportPromptEntryDto {
  @IsOptional() @IsIn(["fulltext", "template"]) mode?: ReportPromptMode;
  @IsOptional() @IsString() @MaxLength(REPORT_SYSTEM_PROMPT_MAX_LENGTH) fulltext?: string;
  @IsOptional() @IsString() @MaxLength(80) templateId?: string | null;
  @IsOptional() @IsObject() templateValues?: Record<string, string>;
}

export class ReportPromptConfigsMapDto {
  @IsOptional() @ValidateNested() @Type(() => ReportPromptEntryDto) daily?: ReportPromptEntryDto;
  @IsOptional() @ValidateNested() @Type(() => ReportPromptEntryDto) weekly?: ReportPromptEntryDto;
  @IsOptional() @ValidateNested() @Type(() => ReportPromptEntryDto) monthly?: ReportPromptEntryDto;
  @IsOptional() @ValidateNested() @Type(() => ReportPromptEntryDto) quarterly?: ReportPromptEntryDto;
  @IsOptional() @ValidateNested() @Type(() => ReportPromptEntryDto) yearly?: ReportPromptEntryDto;
}

export class CreateReportPromptProfileDto {
  @IsString() @MaxLength(80) name!: string;
  @IsOptional() @IsString() @MaxLength(240) description?: string;
  @IsIn(REPORT_TYPES) reportType!: ReportType;
  @IsOptional() @IsArray() @IsString({ each: true }) groupIds?: string[];
  @IsOptional() @IsIn(["fulltext", "template"]) mode?: ReportPromptMode;
  @IsOptional() @IsString() @MaxLength(REPORT_SYSTEM_PROMPT_MAX_LENGTH) fulltext?: string;
  @IsOptional() @IsString() @MaxLength(80) templateId?: string | null;
  @IsOptional() @IsObject() templateValues?: Record<string, string>;
  @IsOptional() @IsArray() @IsIn(["email", "webhook", "wecom"], { each: true }) deliveryChannels?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) deliveryRecipients?: string[];
  @IsOptional() @IsIn(["current", "previous"]) periodScope?: ReportPeriodScope;
}

export class UpdateReportPromptProfileDto extends CreateReportPromptProfileDto {}

export class ReportPromptTemplateFieldDto {
  @IsString() @MaxLength(40) key!: string;
  @IsOptional() @IsString() @MaxLength(60) label?: string;
  @IsOptional() @IsString() @MaxLength(160) placeholder?: string;
  @IsOptional() @IsString() @MaxLength(500) defaultValue?: string;
  @IsOptional() @IsBoolean() multiline?: boolean;
  @IsOptional() @IsArray() @IsString({ each: true }) options?: string[];
}

export class CreateReportPromptTemplateDto {
  @IsString() @MaxLength(80) name!: string;
  @IsOptional() @IsString() @MaxLength(240) description?: string;
  @IsOptional() @IsIn(["template", "fulltext"]) kind?: ReportPromptMode;
  @IsString() @MaxLength(REPORT_SYSTEM_PROMPT_MAX_LENGTH) content!: string;
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReportPromptTemplateFieldDto)
  fields?: ReportPromptTemplateFieldDto[];
}

export class UpdateReportPromptTemplateDto extends CreateReportPromptTemplateDto {}

export class CreateReportScheduleDto {
  @IsOptional() @IsString() name?: string;
  @IsIn(REPORT_TYPES) reportType!: ReportType;
  @IsOptional() @IsArray() @IsString({ each: true }) groupIds?: string[];
  @IsOptional() @IsString() timezone?: string;
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) sendTime!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(7) weekDay?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(31) monthDay?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3) quarterMonth?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) yearMonth?: number;
  @IsOptional() @IsIn(REPORT_PERIOD_SCOPES) periodScope?: ReportPeriodScope;
  @IsArray() @IsIn(["email", "webhook", "wecom"], { each: true }) channels!: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) recipients?: string[];
  @IsOptional() @IsString() @MaxLength(64) promptId?: string | null;
  @IsOptional() @IsString() @MaxLength(REPORT_SYSTEM_PROMPT_MAX_LENGTH) systemPrompt?: string | null;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

export class UpdateReportScheduleDto extends CreateReportScheduleDto {}

export class GenerateReportDto {
  @IsIn(REPORT_TYPES) reportType!: ReportType;
  @IsOptional() @IsIn(REPORT_PERIOD_SCOPES) periodScope?: ReportPeriodScope;
  @IsOptional() @IsArray() @IsString({ each: true }) groupIds?: string[];
  @IsOptional() @IsString() @MaxLength(64) promptId?: string | null;
  @IsOptional() @IsString() @MaxLength(REPORT_SYSTEM_PROMPT_MAX_LENGTH) systemPrompt?: string;
  @IsOptional() @IsBoolean() saveAsDefaultPrompt?: boolean;
  @IsOptional() @ValidateNested() @Type(() => ReportPromptEntryDto) promptConfig?: ReportPromptEntryDto;
  @IsOptional() @IsBoolean() send?: boolean;
  @IsOptional() @IsArray() @IsIn(["email", "webhook", "wecom"], { each: true }) channels?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) recipients?: string[];
}

export class UpdateReportPromptsDto {
  @IsOptional() @IsString() @MaxLength(REPORT_SYSTEM_PROMPT_MAX_LENGTH) daily?: string;
  @IsOptional() @IsString() @MaxLength(REPORT_SYSTEM_PROMPT_MAX_LENGTH) weekly?: string;
  @IsOptional() @IsString() @MaxLength(REPORT_SYSTEM_PROMPT_MAX_LENGTH) monthly?: string;
  @IsOptional() @IsString() @MaxLength(REPORT_SYSTEM_PROMPT_MAX_LENGTH) quarterly?: string;
  @IsOptional() @IsString() @MaxLength(REPORT_SYSTEM_PROMPT_MAX_LENGTH) yearly?: string;
  @IsOptional() @ValidateNested() @Type(() => ReportPromptConfigsMapDto) configs?: ReportPromptConfigsMapDto;
}

export class UpdateReportContentDto {
  @IsOptional() @IsString() title?: string;
  @IsString() contentMarkdown!: string;
  @IsOptional() @IsString() @MaxLength(4000) summaryMarkdown?: string;
  @IsOptional() @IsString() editInstruction?: string;
}
