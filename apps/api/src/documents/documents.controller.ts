import { Controller, Get, Param, Query } from "@nestjs/common";
import { DocumentsService } from "./documents.service";
import { ListDocumentsDto } from "./documents.dto";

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

  @Get("events")
  events(@Query("limit") limit?: string) {
    return this.documents.listEvents(Number(limit ?? 100));
  }
}

