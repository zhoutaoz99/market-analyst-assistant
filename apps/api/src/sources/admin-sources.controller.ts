import { Controller, Get, Param, Query } from "@nestjs/common";
import { Roles, SkipTenantScope } from "../auth/auth.decorators";
import { AdminSourcesService } from "./admin-sources.service";
import { AdminListSourceDocumentsDto } from "./sources.dto";

@SkipTenantScope()
@Controller("admin/sources")
@Roles("admin")
export class AdminSourcesController {
  constructor(private readonly adminSources: AdminSourcesService) {}

  @Get("targets")
  listTargets(@Query("search") search?: string) {
    return this.adminSources.listTargets(search);
  }

  @Get("documents")
  listDocuments(@Query() query: AdminListSourceDocumentsDto) {
    return this.adminSources.listDocuments(query);
  }

  @Get("documents/:documentId")
  getDocument(
    @Param("documentId") documentId: string,
    @Query("tenantId") tenantId?: string,
  ) {
    return this.adminSources.getDocument(tenantId, documentId);
  }

  @Get()
  list(
    @Query("tenantId") tenantId?: string,
    @Query("userId") userId?: string,
    @Query("provider") provider?: string,
    @Query("status") status?: string,
    @Query("search") search?: string,
  ) {
    return this.adminSources.listSources({ tenantId, userId, provider, status, search });
  }
}
