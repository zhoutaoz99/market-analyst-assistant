import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { Roles } from "../auth/auth.decorators";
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

  @Get("report-schedules")
  listSchedules() { return this.reports.listSchedules(); }

  @Post("report-schedules")
  createSchedule(@Body() dto: CreateReportScheduleDto) { return this.reports.createSchedule(dto); }

  @Patch("report-schedules/:id")
  updateSchedule(@Param("id") id: string, @Body() dto: UpdateReportScheduleDto) {
    return this.reports.updateSchedule(id, dto);
  }

  @Delete("report-schedules/:id")
  deleteSchedule(@Param("id") id: string) { return this.reports.deleteSchedule(id); }

  @Get("reports")
  list(@Query("limit") limit?: string) { return this.reports.listReports(Number(limit ?? 50)); }

  @Get("reports/:id")
  get(@Param("id") id: string) { return this.reports.getReport(id); }

  @Patch("reports/:id")
  update(@Param("id") id: string, @Body() dto: UpdateReportContentDto) {
    return this.reports.updateReport(id, dto, "manual");
  }

  @Delete("reports/:id")
  delete(@Param("id") id: string) { return this.reports.deleteReport(id); }

  @Get("reports/:id/versions")
  versions(@Param("id") id: string) { return this.reports.listVersions(id); }

  @Post("reports/generate")
  generate(@Body() dto: GenerateReportDto) { return this.reports.generateManual(dto); }

  @Post("reports/:id/send")
  send(@Param("id") id: string, @Body() body: { channels?: string[]; recipients?: string[] }) {
    return this.reports.sendReport(id, body.channels, body.recipients);
  }

  @Roles("admin")
  @Post("settings/llm/test")
  testLlm() { return this.llm.test(); }
}
