import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from "@nestjs/common";
import {
  CurrentTenant,
  CurrentTenantId,
  CurrentUser,
  RequirePermissions,
  Roles,
  SkipTenantScope,
} from "../auth/auth.decorators";
import { PublicUser } from "../auth/auth.types";
import type { TenantRequestContext } from "../tenants/tenant.types";
import { LlmService } from "./llm.service";
import {
  CreateReportPromptProfileDto,
  CreateReportPromptTemplateDto,
  CreateReportScheduleDto,
  GenerateReportDto,
  UpdateReportContentDto,
  UpdateReportPromptProfileDto,
  UpdateReportPromptsDto,
  UpdateReportPromptTemplateDto,
  UpdateReportScheduleDto,
} from "./reports.dto";
import { ReportsService } from "./reports.service";

@Controller()
export class ReportsController {
  constructor(private readonly reports: ReportsService, private readonly llm: LlmService) {}

  @RequirePermissions("schedules:read")
  @Get("report-schedules")
  listSchedules(@CurrentTenantId() tenantId: string) {
    return this.reports.listSchedules(tenantId);
  }

  @RequirePermissions("schedules:write")
  @Post("report-schedules")
  createSchedule(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: CreateReportScheduleDto,
  ) {
    return this.reports.createSchedule(tenantId, dto, actor?.id);
  }

  @RequirePermissions("schedules:write")
  @Patch("report-schedules/:id")
  updateSchedule(
    @CurrentTenantId() tenantId: string,
    @Param("id") id: string,
    @Body() dto: UpdateReportScheduleDto,
  ) {
    return this.reports.updateSchedule(tenantId, id, dto);
  }

  @RequirePermissions("schedules:write")
  @Delete("report-schedules/:id")
  deleteSchedule(@CurrentTenantId() tenantId: string, @Param("id") id: string) {
    return this.reports.deleteSchedule(tenantId, id);
  }

  @RequirePermissions("reports:read")
  @Get("reports")
  list(@CurrentTenantId() tenantId: string, @Query("limit") limit?: string) {
    return this.reports.listReports(tenantId, Number(limit ?? 50));
  }

  @RequirePermissions("reports:read")
  @Get("reports/prompts")
  getPrompts(@CurrentTenantId() tenantId: string) {
    return this.reports.getReportPrompts(tenantId);
  }

  @RequirePermissions("reports:write")
  @Put("reports/prompts")
  updatePrompts(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: UpdateReportPromptsDto,
  ) {
    return this.reports.updateReportPrompts(tenantId, dto, actor?.id);
  }

  @RequirePermissions("reports:write")
  @Post("reports/prompt-profiles")
  createPromptProfile(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: CreateReportPromptProfileDto,
  ) {
    return this.reports.createReportPromptProfile(tenantId, dto, actor?.id);
  }

  @RequirePermissions("reports:write")
  @Patch("reports/prompt-profiles/:id")
  updatePromptProfile(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Param("id") id: string,
    @Body() dto: UpdateReportPromptProfileDto,
  ) {
    return this.reports.updateReportPromptProfile(tenantId, id, dto, actor?.id);
  }

  @RequirePermissions("reports:write")
  @Delete("reports/prompt-profiles/:id")
  deletePromptProfile(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Param("id") id: string,
  ) {
    return this.reports.deleteReportPromptProfile(tenantId, id, actor?.id);
  }

  @RequirePermissions("reports:write")
  @Post("reports/prompt-profiles/:id/run")
  runProfileNow(
    @CurrentTenantId() tenantId: string,
    @CurrentTenant() tenantContext: TenantRequestContext | undefined,
    @CurrentUser() actor: PublicUser | undefined,
    @Param("id") id: string,
  ) {
    const canSendReports = Boolean(tenantContext?.permissions.includes("reports:send"));
    return this.reports.runReportProfileNow(tenantId, id, actor?.id, canSendReports);
  }

  @RequirePermissions("reports:write")
  @Post("reports/prompt-templates")
  createPromptTemplate(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: CreateReportPromptTemplateDto,
  ) {
    return this.reports.createReportPromptTemplate(tenantId, dto, actor?.id);
  }

  @RequirePermissions("reports:write")
  @Patch("reports/prompt-templates/:id")
  updatePromptTemplate(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Param("id") id: string,
    @Body() dto: UpdateReportPromptTemplateDto,
  ) {
    return this.reports.updateReportPromptTemplate(tenantId, id, dto, actor?.id);
  }

  @RequirePermissions("reports:write")
  @Delete("reports/prompt-templates/:id")
  deletePromptTemplate(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Param("id") id: string,
  ) {
    return this.reports.deleteReportPromptTemplate(tenantId, id, actor?.id);
  }

  @RequirePermissions("reports:read")
  @Get("reports/:id")
  get(@CurrentTenantId() tenantId: string, @Param("id") id: string) {
    return this.reports.getReport(tenantId, id);
  }

  @RequirePermissions("reports:write")
  @Patch("reports/:id")
  update(
    @CurrentTenantId() tenantId: string,
    @Param("id") id: string,
    @Body() dto: UpdateReportContentDto,
  ) {
    return this.reports.updateReport(tenantId, id, dto, "manual");
  }

  @RequirePermissions("reports:write")
  @Delete("reports/:id")
  delete(@CurrentTenantId() tenantId: string, @Param("id") id: string) {
    return this.reports.deleteReport(tenantId, id);
  }

  @RequirePermissions("reports:read")
  @Get("reports/:id/versions")
  versions(@CurrentTenantId() tenantId: string, @Param("id") id: string) {
    return this.reports.listVersions(tenantId, id);
  }

  @RequirePermissions("reports:write")
  @Post("reports/generate")
  generate(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: GenerateReportDto,
  ) {
    return this.reports.generateManual(tenantId, dto, actor?.id);
  }

  @RequirePermissions("reports:send")
  @Post("reports/:id/send")
  send(
    @CurrentTenantId() tenantId: string,
    @Param("id") id: string,
    @Body() body: { channels?: string[]; recipients?: string[] },
  ) {
    return this.reports.sendReport(tenantId, id, body.channels, body.recipients);
  }

  @SkipTenantScope()
  @Roles("admin")
  @Post("settings/llm/test")
  testLlm() {
    return this.llm.test();
  }
}
