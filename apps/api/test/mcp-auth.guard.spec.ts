import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { ExecutionContext, ForbiddenException, HttpException, UnauthorizedException } from "@nestjs/common";
import { McpAuditService } from "../src/mcp/mcp-audit.service";
import { McpAuthGuard, RequestWithMcpAuth } from "../src/mcp/mcp-auth.guard";
import { McpController } from "../src/mcp/mcp.controller";
import { McpRateLimiter } from "../src/mcp/mcp.rate-limit";
import { McpService } from "../src/mcp/mcp.service";
import { ServiceTokensService } from "../src/service-tokens/service-tokens.service";
import { McpAuthContext } from "../src/service-tokens/service-tokens.types";

function makeExecContext(req: RequestWithMcpAuth, resHeaders: Record<string, string> = {}): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({
        setHeader: (name: string, value: string) => {
          resHeaders[name] = value;
        },
      }),
    }),
  } as unknown as ExecutionContext;
}

function attachExpressHelpers(res: http.ServerResponse) {
  const enhanced = res as http.ServerResponse & {
    status: (code: number) => typeof enhanced;
    json: (payload: unknown) => void;
  };
  enhanced.status = (code: number) => {
    res.statusCode = code;
    return enhanced;
  };
  enhanced.json = (payload: unknown) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(payload));
  };
  return enhanced;
}

describe("McpAuthGuard & McpController Streamable HTTP", () => {
  it("returns uniform 401 AUTH_INVALID_TOKEN for invalid/expired/revoked tokens to prevent enumeration", async () => {
    const tokens = {
      authenticateBearerToken: jest.fn()
        .mockResolvedValueOnce({ ok: false, reason: "not_found" })
        .mockResolvedValueOnce({ ok: false, reason: "expired", tokenId: "stk_1" })
        .mockResolvedValueOnce({ ok: false, reason: "revoked", tokenId: "stk_2" })
        .mockResolvedValueOnce({ ok: false, reason: "tenant_disabled", tokenId: "stk_3", tenantId: "tnt_1" }),
    } as unknown as ServiceTokensService;
    const guard = new McpAuthGuard(tokens, new McpRateLimiter());

    // Missing Authorization
    await expect(guard.canActivate(makeExecContext({ headers: {}, ip: "10.0.0.1" })))
      .rejects.toMatchObject({ response: { error_code: "AUTH_MISSING_TOKEN" } });

    // Not found / expired / revoked -> all return identical 401 AUTH_INVALID_TOKEN
    for (let i = 0; i < 3; i += 1) {
      let caught: unknown;
      try {
        await guard.canActivate(makeExecContext({
          headers: { authorization: `Bearer mcp_${"x".repeat(43)}` },
          ip: "10.0.0.2",
        }));
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(UnauthorizedException);
      expect((caught as UnauthorizedException).getResponse()).toMatchObject({
        error_code: "AUTH_INVALID_TOKEN",
      });
    }

    // Tenant disabled -> 403 AUTH_TENANT_DISABLED
    await expect(guard.canActivate(makeExecContext({
      headers: { authorization: `Bearer mcp_${"x".repeat(43)}` },
      ip: "10.0.0.3",
    }))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rate-limits per token (120/min) with HTTP 429 and Retry-After header", async () => {
    const tokens = {
      authenticateBearerToken: jest.fn().mockResolvedValue({
        ok: true,
        tokenId: "stk_rate",
        tenantId: "tnt_a",
        scopes: ["sources:read"],
      }),
    } as unknown as ServiceTokensService;
    const limiter = new McpRateLimiter();
    const guard = new McpAuthGuard(tokens, limiter);

    for (let i = 0; i < 120; i += 1) {
      const req: RequestWithMcpAuth = { headers: { authorization: `Bearer mcp_${"y".repeat(43)}` }, ip: "10.0.0.5" };
      await expect(guard.canActivate(makeExecContext(req))).resolves.toBe(true);
    }

    const resHeaders: Record<string, string> = {};
    let caught: unknown;
    try {
      await guard.canActivate(
        makeExecContext({ headers: { authorization: `Bearer mcp_${"y".repeat(43)}` }, ip: "10.0.0.5" }, resHeaders),
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(429);
    expect(Number(resHeaders["Retry-After"])).toBeGreaterThanOrEqual(1);
  });

  it("handles stateless MCP Streamable HTTP over real HTTP (initialize, initialized, ping, tools/list, 403 scope, 400 batch, 405 GET/DELETE)", async () => {
    const mcpService = new McpService(
      {} as never,
      {} as never,
      {} as never,
      { recordAsync: jest.fn() } as unknown as McpAuditService,
      {} as never,
      new McpRateLimiter(),
    );
    const audit = { recordAsync: jest.fn() } as unknown as McpAuditService;
    const controller = new McpController(mcpService, new McpRateLimiter(), audit);

    const auth: McpAuthContext = {
      tokenId: "stk_1",
      tenantId: "tnt_a",
      scopes: ["sources:read", "sources:profile", "sync:claim", "documents:write"],
      requestId: "req_1",
      ipAddress: "127.0.0.1",
    };

    const server = http.createServer(async (req, res) => {
      const enhancedRes = attachExpressHelpers(res);
      if (req.method === "GET") {
        controller.handleGet(enhancedRes as never);
        return;
      }
      if (req.method === "DELETE") {
        controller.handleDelete(enhancedRes as never);
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
      const mcpReq = Object.assign(req, { mcpAuth: auth, body });
      await controller.handlePost(mcpReq as never, enhancedRes as never);
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/v1/mcp`;
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };

    try {
      // 1. initialize
      const initRes = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "octop", version: "1.0" },
          },
        }),
      });
      expect(initRes.status).toBe(200);
      expect(initRes.headers.get("mcp-session-id")).toBeNull();
      expect(await initRes.json()).toMatchObject({
        jsonrpc: "2.0",
        id: 1,
        result: {
          serverInfo: { name: "market-analyst" },
          capabilities: { tools: { listChanged: false } },
        },
      });

      // 2. notifications/initialized -> 202
      const notifRes = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      expect(notifRes.status).toBe(202);

      // 3. ping -> 200
      const pingRes = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" }),
      });
      expect(pingRes.status).toBe(200);
      expect(await pingRes.json()).toMatchObject({ jsonrpc: "2.0", id: 9, result: {} });

      // 4. tools/list returns exact 8 core tools for standard collector scopes
      const listRes = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
      expect(listBody.result.tools.map((t) => t.name)).toEqual([
        "list_sources",
        "get_source",
        "update_source_profile",
        "check_known_urls",
        "ingest_articles",
        "complete_source_sync",
        "report_source_error",
        "start_source_sync",
      ]);

      // 5. tools/call without documents:read / documents:delete scope -> HTTP 403 AUTH_SCOPE_DENIED
      const deniedRes = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "search_documents", arguments: { query: "FDA" } },
        }),
      });
      expect(deniedRes.status).toBe(403);
      expect(await deniedRes.json()).toMatchObject({ error_code: "AUTH_SCOPE_DENIED" });

      const deniedDeleteRes = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "delete_document",
            arguments: {
              document_id: "doc_1",
              expected_url: "https://news.foodmate.net/1.html",
              reason: "test",
            },
          },
        }),
      });
      expect(deniedDeleteRes.status).toBe(403);
      expect(await deniedDeleteRes.json()).toMatchObject({ error_code: "AUTH_SCOPE_DENIED" });

      const deniedBatchDeleteRes = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "delete_documents",
            arguments: {
              items: [{ document_id: "doc_1", expected_url: "https://news.foodmate.net/1.html" }],
              reason: "test",
            },
          },
        }),
      });
      expect(deniedBatchDeleteRes.status).toBe(403);
      expect(await deniedBatchDeleteRes.json()).toMatchObject({ error_code: "AUTH_SCOPE_DENIED" });

      // 6. Batch JSON-RPC array -> HTTP 400 -32600
      const batchRes = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]),
      });
      expect(batchRes.status).toBe(400);
      expect(await batchRes.json()).toMatchObject({ error: { code: -32600 } });

      // 7. GET & DELETE -> HTTP 405
      const getRes = await fetch(url, { method: "GET" });
      expect(getRes.status).toBe(405);
      expect(getRes.headers.get("allow")).toBe("POST");

      const delRes = await fetch(url, { method: "DELETE" });
      expect(delRes.status).toBe(405);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
