import { Module } from "@nestjs/common";
import { FetchersModule } from "../fetchers/fetchers.module";
import { LlmModule } from "../llm/llm.module";
import { ArticleSummaryService } from "./article-summary.service";
import { DocumentsController } from "./documents.controller";
import { DocumentsService } from "./documents.service";

@Module({
  imports: [FetchersModule, LlmModule],
  controllers: [DocumentsController],
  providers: [ArticleSummaryService, DocumentsService],
  exports: [ArticleSummaryService, DocumentsService],
})
export class DocumentsModule {}
