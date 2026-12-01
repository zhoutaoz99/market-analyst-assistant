import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from "@nestjs/common";
import {
  CurrentTenantId,
  CurrentUser,
  RequirePermissions,
  Roles,
  SkipTenantScope,
} from "../auth/auth.decorators";
import { PublicUser } from "../auth/auth.types";
import { LlmService } from "./llm.service";
import {
  CreateReportScheduleDto,
  GenerateReportDto,
  UpdateReportContentDto,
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
