import { Body, Controller, Delete, Get, Param, Post, Query } from "@nestjs/common";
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

  @Get("documents")
  list(@Query() query: ListDocumentsDto) {
    return this.documents.list(query);
  }

  @Get("documents/:id")
  get(@Param("id") id: string) {
    return this.documents.get(id);
  }

  @Get("sources/:sourceId/timeline")
  timeline(@Param("sourceId") sourceId: string, @Query() query: ListTimelineDto) {
    return this.documents.timeline(sourceId, query);
  }

  @Delete("documents/:id")
  delete(@Param("id") id: string) {
    return this.documents.delete(id);
  }

  @Post("documents/import")
  importWechatArticle(@Body() dto: ImportWechatDocumentDto) {
    return this.documents.importWechatArticle(dto.url);
  }

  @Post("documents/import/batch")
  importWechatArticles(@Body() dto: ImportWechatDocumentsDto) {
    return this.documents.importWechatArticles(dto.urls);
  }

  @Get("events")
  events(@Query("limit") limit?: string) {
    return this.documents.listEvents(Number(limit ?? 100));
  }
}
