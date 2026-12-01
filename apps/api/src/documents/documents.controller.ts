import { Body, Controller, Delete, Get, Param, Post, Query } from "@nestjs/common";
import { CurrentTenantId, CurrentUser, RequirePermissions } from "../auth/auth.decorators";
import { PublicUser } from "../auth/auth.types";
import { DocumentsService } from "./documents.service";
import {
  ImportWechatDocumentDto,
  ImportWechatDocumentsDto,
  ListDocumentsDto,
  ListTimelineDto,
} from "./documents.dto";

@Controller()
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @RequirePermissions("documents:read")
  @Get("documents")
  list(@CurrentTenantId() tenantId: string, @Query() query: ListDocumentsDto) {
    return this.documents.list(tenantId, query);
  }

  @RequirePermissions("documents:read")
  @Get("documents/:id")
  get(@CurrentTenantId() tenantId: string, @Param("id") id: string) {
    return this.documents.get(tenantId, id);
  }

  @RequirePermissions("documents:read")
  @Get("sources/:sourceId/timeline")
  timeline(
    @CurrentTenantId() tenantId: string,
    @Param("sourceId") sourceId: string,
    @Query() query: ListTimelineDto,
  ) {
    return this.documents.timeline(tenantId, sourceId, query);
  }

  @RequirePermissions("documents:delete")
  @Delete("documents/:id")
  delete(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Param("id") id: string,
  ) {
    return this.documents.delete(tenantId, id, actor?.id);
  }

  @RequirePermissions("documents:import")
  @Post("documents/import")
  importWechatArticle(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: ImportWechatDocumentDto,
  ) {
    return this.documents.importWechatArticle(tenantId, dto.url, actor?.id);
  }

  @RequirePermissions("documents:import")
  @Post("documents/import/batch")
  importWechatArticles(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() actor: PublicUser,
    @Body() dto: ImportWechatDocumentsDto,
  ) {
    return this.documents.importWechatArticles(tenantId, dto.urls, actor?.id);
  }

  @RequirePermissions("documents:read")
  @Get("events")
  events(@CurrentTenantId() tenantId: string, @Query("limit") limit?: string) {
    return this.documents.listEvents(tenantId, Number(limit ?? 100));
  }
}
