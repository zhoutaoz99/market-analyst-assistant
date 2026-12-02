import { Module } from "@nestjs/common";
import { FetchersModule } from "../fetchers/fetchers.module";
import { LlmModule } from "../llm/llm.module";
import { ArticleSummaryService } from "./article-summary.service";
import { DocumentIngestWriter } from "./document-ingest-writer";
import { DocumentsController } from "./documents.controller";
import { DocumentsService } from "./documents.service";

@Module({
  imports: [FetchersModule, LlmModule],
  controllers: [DocumentsController],
  providers: [ArticleSummaryService, DocumentIngestWriter, DocumentsService],
  exports: [ArticleSummaryService, DocumentIngestWriter, DocumentsService],
})
export class DocumentsModule {}
