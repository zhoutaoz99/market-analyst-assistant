import { BadGatewayException, Body, Controller, Delete, Get, Param, Patch, Post, Query, Res } from "@nestjs/common";
import { ProviderError } from "../providers/provider.types";
import { IngestionProgress, IngestionService } from "../ingestion/ingestion.service";
import {
  CreateGroupDto,
  CreateRssSourceDto,
  UpdateGroupDto,
  UpdateRssBindingDto,
  UpdateSourceDto,
} from "./sources.dto";
import { SourcesService } from "./sources.service";

interface StreamResponse {
  writableEnded: boolean;
  status(code: number): StreamResponse;
  setHeader(name: string, value: string): void;
  flushHeaders(): void;
  on(event: string, listener: () => void): unknown;
  write(chunk: string): unknown;
  end(): unknown;
}

@Controller()
export class SourcesController {
  constructor(
    private readonly sources: SourcesService,
    private readonly ingestion: IngestionService,
  ) {}

  @Get("groups")
  listGroups() {
    return this.sources.listGroups();
  }

  @Post("groups")
  createGroup(@Body() dto: CreateGroupDto) {
    return this.sources.createGroup(dto);
  }

  @Patch("groups/:id")
  updateGroup(@Param("id") id: string, @Body() dto: UpdateGroupDto) {
    return this.sources.updateGroup(id, dto);
  }

  @Delete("groups/:id")
  deleteGroup(@Param("id") id: string) {
    return this.sources.deleteGroup(id);
  }

  @Get("sources")
  listSources(@Query("group_id") groupId?: string) {
    return this.sources.listSources(groupId);
  }

  @Get("sources/rss")
  listRssSources() {
    return this.sources.listRssSources();
  }

  @Post("sources/rss")
  async createRssSource(@Body() dto: CreateRssSourceDto) {
    try {
      const source = await this.sources.createRssSource(dto);
      try {
        const initialSync = await this.ingestion.syncSource(source.id, true);
        return { ...source, initial_sync: initialSync };
      } catch (error) {
        return {
          ...source,
          initial_sync: {
            status: "failed",
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    } catch (error) {
      if (error instanceof ProviderError) throw new BadGatewayException(error.message);
      throw error;
    }
  }

  @Post("sources/rss/stream")
  createRssSourceStream(
    @Body() dto: CreateRssSourceDto,
    @Res() response: StreamResponse,
  ) {
    return streamResponse(response, async (emit) => {
      emit({ type: "progress", stage: "validating", completed: 0, total: 1 });
      const source = await this.sources.createRssSource(dto);
      emit({ type: "progress", stage: "validating", completed: 1, total: 1 });
      try {
        const initialSync = await this.ingestion.syncSource(source.id, true, (progress) => {
          emit({ type: "progress", ...progress });
        });
        return { ...source, initial_sync: initialSync };
      } catch (error) {
        return {
          ...source,
          initial_sync: {
            status: "failed",
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    });
  }

  @Patch("sources/:id")
  updateSource(@Param("id") id: string, @Body() dto: UpdateSourceDto) {
    return this.sources.updateSource(id, dto);
  }

  @Patch("sources/:id/bindings/rss")
  async updateRssBinding(@Param("id") id: string, @Body() dto: UpdateRssBindingDto) {
    try {
      return await this.sources.updateRssBinding(id, dto);
    } catch (error) {
      if (error instanceof ProviderError) throw new BadGatewayException(error.message);
      throw error;
    }
  }

  @Delete("sources/:id")
  deleteSource(@Param("id") id: string) {
    return this.sources.deleteSource(id);
  }
}

async function streamResponse(
  response: StreamResponse,
  action: (emit: (event: RssSourceStreamEvent) => void) => Promise<unknown>,
) {
  response.status(200);
  response.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  response.setHeader("Cache-Control", "no-cache, no-transform");
  response.setHeader("Connection", "keep-alive");
  response.setHeader("X-Accel-Buffering", "no");
  response.flushHeaders();
  let closed = false;
  response.on("close", () => { closed = true; });
  const write = (event: unknown) => {
    if (!closed && !response.writableEnded) response.write(`${JSON.stringify(event)}\n`);
  };
  write({ type: "connected" });
  try {
    const source = await action(write);
    write({ type: "done", source });
  } catch (error) {
    write({ type: "error", message: error instanceof Error ? error.message : String(error) });
  } finally {
    if (!response.writableEnded) response.end();
  }
}

type RssSourceStreamEvent =
  | { type: "progress"; stage: "validating"; completed: number; total: number }
  | ({ type: "progress" } & IngestionProgress);
