import { DeliveryService } from "../src/reports/delivery.service";
import {
  buildWeComFileSummaryMarkdown,
  buildWeComMarkdownFilename,
  parseWeComChatIds,
  splitWeComMarkdown,
  WeComBotService,
  type WeComWsLike,
} from "../src/settings/wecom-bot.service";

class MockWeComWs implements WeComWsLike {
  readyState = 1;
  readonly sentFrames: Array<Record<string, unknown>> = [];
  closed = false;

  private readonly listeners: Record<string, Array<(ev: unknown) => void>> = {
    open: [],
    message: [],
    error: [],
    close: [],
  };

  constructor(private readonly onSend: (ws: MockWeComWs, frame: Record<string, unknown>) => void) {
    queueMicrotask(() => {
      for (const fn of this.listeners.open) fn(undefined);
    });
  }

  addEventListener(type: string, listener: (ev: any) => void) {
    this.listeners[type]?.push(listener);
  }

  send(data: string) {
    const parsed = JSON.parse(data) as Record<string, unknown>;
    this.sentFrames.push(parsed);
    this.onSend(this, parsed);
  }

  emitMessage(frame: Record<string, unknown>) {
    const payload = JSON.stringify(frame);
    queueMicrotask(() => {
      for (const fn of this.listeners.message) fn({ data: payload });
    });
  }

  close() {
    this.closed = true;
  }
}

describe("WeComBotService & DeliveryService (wecom)", () => {
  test("parseWeComChatIds separates WeCom userIds from emails and deduplicates", () => {
    expect(
      parseWeComChatIds(["alice@example.com", "0073", "ZhangSan", "0073", " "]),
    ).toEqual(["0073", "ZhangSan"]);
    expect(parseWeComChatIds("0073，ZhangSan; LiSi|0073\nfoo@bar.com")).toEqual([
      "0073",
      "ZhangSan",
      "LiSi",
    ]);
  });

  test("splitWeComMarkdown keeps short report intact and splits long report under byte limit", () => {
    const shortChunks = splitWeComMarkdown("每日市场简报", "核心要点一\n\n核心要点二");
    expect(shortChunks).toHaveLength(1);
    expect(shortChunks[0]).toContain("# 每日市场简报");

    const para = "微生物与益生菌市场动态分析：头部企业加速产能扩张与临床验证。".repeat(12);
    const longBody = Array.from({ length: 12 }, (_, idx) => `## 第 ${idx + 1} 节\n${para}`).join("\n\n");
    const chunks = splitWeComMarkdown("行业深度周报", longBody, 1200);
    expect(chunks.length).toBeGreaterThan(2);
    for (let i = 0; i < chunks.length; i += 1) {
      expect(Buffer.byteLength(chunks[i], "utf8")).toBeLessThanOrEqual(1200);
      expect(chunks[i]).toContain(`# 行业深度周报（${i + 1}/${chunks.length}）`);
    }
  });

  test("generateQrCode and pollQrCode parse WeCom QR endpoints", async () => {
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/ai/qc/generate")) {
        return new Response(
          JSON.stringify({
            data: { scode: "sc_abc123", auth_url: "https://work.weixin.qq.com/ai/qc/c?s=sc_abc123" },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/ai/qc/query_result?scode=sc_abc123")) {
        return new Response(
          JSON.stringify({
            data: {
              status: "success",
              bot_info: { botid: "aib_test_1", secret: "sec_test_1" },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ data: { status: "init" } }), { status: 200 });
    });

    const service = WeComBotService.createForTesting({ fetchImpl: fetchMock as unknown as typeof fetch });
    const qr = await service.generateQrCode();
    expect(qr).toEqual({
      scode: "sc_abc123",
      authUrl: "https://work.weixin.qq.com/ai/qc/c?s=sc_abc123",
    });

    const polled = await service.pollQrCode("sc_abc123");
    expect(polled).toEqual({
      status: "success",
      botId: "aib_test_1",
      secret: "sec_test_1",
    });

    await expect(service.pollQrCode("../bad scode")).rejects.toThrow("无效的扫码会话码");
  });

  test("sendMarkdown authenticates via aibot_subscribe and sends aibot_send_msg", async () => {
    let lastWs: MockWeComWs | null = null;
    const service = WeComBotService.createForTesting({
      wsFactory: () => {
        lastWs = new MockWeComWs((ws, frame) => {
          const reqId = (frame.headers as { req_id?: string })?.req_id ?? "";
          if (frame.cmd === "aibot_subscribe") {
            ws.emitMessage({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
          } else if (frame.cmd === "aibot_send_msg") {
            ws.emitMessage({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
          }
        });
        return lastWs;
      },
    });

    const res = await service.sendMarkdown({
      botId: "aib_123",
      secret: "sec_456",
      chatId: "0073",
      title: "日报",
      markdown: "今日重点资讯总结",
    });

    expect(res).toEqual({ chunks: 1 });
    expect(lastWs).not.toBeNull();
    expect(lastWs!.closed).toBe(true);
    expect(lastWs!.sentFrames).toHaveLength(2);
    expect(lastWs!.sentFrames[0]).toMatchObject({
      cmd: "aibot_subscribe",
      body: { bot_id: "aib_123", secret: "sec_456" },
    });
    expect(lastWs!.sentFrames[1]).toMatchObject({
      cmd: "aibot_send_msg",
      body: {
        chatid: "0073",
        msgtype: "markdown",
        markdown: { content: "# 日报\n\n今日重点资讯总结" },
      },
    });
  });

  test("sendMarkdown surfaces WeCom auth and send errcode failures", async () => {
    const authFailService = WeComBotService.createForTesting({
      wsFactory: () =>
        new MockWeComWs((ws, frame) => {
          const reqId = (frame.headers as { req_id?: string })?.req_id ?? "";
          ws.emitMessage({ headers: { req_id: reqId }, errcode: 40001, errmsg: "invalid secret" });
        }),
    });

    await expect(
      authFailService.sendMarkdown({
        botId: "aib_bad",
        secret: "bad",
        chatId: "0073",
        markdown: "test",
      }),
    ).rejects.toThrow("企业微信机器人认证失败（errcode=40001）");

    const freqLimitService = WeComBotService.createForTesting({
      wsFactory: () =>
        new MockWeComWs((ws, frame) => {
          const reqId = (frame.headers as { req_id?: string })?.req_id ?? "";
          if (frame.cmd === "aibot_subscribe") {
            ws.emitMessage({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
          } else if (frame.cmd === "aibot_send_msg") {
            ws.emitMessage({
              headers: { req_id: reqId },
              errcode: 846607,
              errmsg: "aibot send msg frequency limit exceeded",
            });
          }
        }),
    });

    await expect(
      freqLimitService.sendMarkdown({
        botId: "aib_ok",
        secret: "sec_ok",
        chatId: "0073",
        markdown: "test",
      }),
    ).rejects.toThrow("企业微信触发发送频率/互动限制（errcode=846607）");
  });

  test("captureRecipient extracts userid from inbound message and replies confirmation", async () => {
    let lastWs: MockWeComWs | null = null;
    const service = WeComBotService.createForTesting({
      wsFactory: () => {
        lastWs = new MockWeComWs((ws, frame) => {
          const reqId = (frame.headers as { req_id?: string })?.req_id ?? "";
          if (frame.cmd === "aibot_subscribe") {
            ws.emitMessage({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
            setTimeout(() => {
              ws.emitMessage({
                cmd: "aibot_msg_callback",
                headers: { req_id: "inbound_req_1" },
                body: {
                  msgtype: "text",
                  chattype: "single",
                  from: { userid: "ShenYH0073" },
                  text: { content: "绑定" },
                },
              });
            }, 15);
          } else if (frame.cmd === "aibot_respond_msg") {
            ws.emitMessage({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
          }
        });
        return lastWs;
      },
    });

    const result = await service.captureRecipient({
      botId: "aib_123",
      secret: "sec_456",
      workspaceName: "益生菌研究空间",
      timeoutMs: 5000,
    });

    expect(result.captured).toBe(true);
    expect(result.userId).toBe("ShenYH0073");
    expect(lastWs!.sentFrames[1]).toMatchObject({
      cmd: "aibot_respond_msg",
      headers: { req_id: "inbound_req_1" },
    });
  });

  test("startBackgroundRecipientListener prompts on enter_chat and completes activation after user sends a message", async () => {
    let lastWs: MockWeComWs | null = null;
    const capturedIds: string[] = [];
    const service = WeComBotService.createForTesting({
      wsFactory: () => {
        lastWs = new MockWeComWs((ws, frame) => {
          const reqId = (frame.headers as { req_id?: string })?.req_id ?? "";
          if (frame.cmd === "aibot_subscribe") {
            ws.emitMessage({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
            // Step 1: user opens chat (enter_chat) — should reply welcome prompt and keep listening
            setTimeout(() => {
              ws.emitMessage({
                cmd: "aibot_event_callback",
                headers: { req_id: "enter_req_9" },
                body: {
                  msgtype: "event",
                  chattype: "single",
                  from: { userid: "FangBo88" },
                  event: { eventtype: "enter_chat" },
                },
              });
            }, 15);
            // Step 2: user actually replies "1" — should complete activation
            setTimeout(() => {
              ws.emitMessage({
                cmd: "aibot_msg_callback",
                headers: { req_id: "msg_req_10" },
                body: {
                  msgtype: "text",
                  chattype: "single",
                  from: { userid: "FangBo88" },
                  text: { content: "1" },
                },
              });
            }, 55);
          } else if (frame.cmd === "aibot_respond_msg") {
            ws.emitMessage({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
          }
        });
        return lastWs;
      },
    });

    const initial = service.startBackgroundRecipientListener({
      tenantId: "tnt_silent_1",
      botId: "aib_silent_1",
      secret: "sec_silent_1",
      workspaceName: "益生菌情报空间",
      durationMs: 10000,
      onCaptured: async (userId) => {
        capturedIds.push(userId);
      },
    });

    expect(initial.state).toBe("listening");

    // After enter_chat (35ms), should still be listening and have sent welcome prompt
    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(capturedIds).toEqual([]);
    expect(service.getBackgroundListenerStatus("tnt_silent_1").state).toBe("listening");
    expect(lastWs!.sentFrames[1]).toMatchObject({
      cmd: "aibot_respond_welcome_msg",
      headers: { req_id: "enter_req_9" },
      body: { msgtype: "text" },
    });

    // After user sends message (130ms), activation completes and WS closes cleanly
    await new Promise((resolve) => setTimeout(resolve, 110));
    expect(capturedIds).toEqual(["FangBo88"]);
    expect(service.getBackgroundListenerStatus("tnt_silent_1")).toMatchObject({
      state: "captured",
      userId: "FangBo88",
    });
    expect(lastWs!.sentFrames[2]).toMatchObject({
      cmd: "aibot_respond_msg",
      headers: { req_id: "msg_req_10" },
    });
    expect(lastWs!.closed).toBe(true);
    service.onModuleDestroy();
  });

  test("sendMarkdown preempts active background listener for the same botId cleanly", async () => {
    const createdSockets: MockWeComWs[] = [];
    const service = WeComBotService.createForTesting({
      wsFactory: () => {
        const ws = new MockWeComWs((sock, frame) => {
          const reqId = (frame.headers as { req_id?: string })?.req_id ?? "";
          if (frame.cmd === "aibot_subscribe" || frame.cmd === "aibot_send_msg") {
            sock.emitMessage({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
          }
        });
        createdSockets.push(ws);
        return ws;
      },
    });

    service.startBackgroundRecipientListener({
      tenantId: "tnt_preempt",
      botId: "aib_shared",
      secret: "sec_shared",
      durationMs: 30000,
      onCaptured: async () => undefined,
    });

    expect(createdSockets).toHaveLength(1);
    expect(createdSockets[0].closed).toBe(false);

    const sendRes = await service.sendMarkdown({
      botId: "aib_shared",
      secret: "sec_shared",
      chatId: "0073",
      title: "测试",
      markdown: "正文",
    });

    expect(sendRes).toEqual({ chunks: 1 });
    expect(createdSockets[0].closed).toBe(true);
    expect(createdSockets).toHaveLength(2);
    expect(createdSockets[1].closed).toBe(true);
    service.onModuleDestroy();
  });

  test("buildWeComMarkdownFilename strips internal manual period keys and appends .md", () => {
    expect(buildWeComMarkdownFilename("益生菌/行业:日报*", "2026-12-08")).toBe(
      "2026-12-08 益生菌 行业 日报.md",
    );
    expect(buildWeComMarkdownFilename("2026年12月 通用行业月报", "manual:monthly:2026-12-07-183742")).toBe(
      "2026年12月 通用行业月报.md",
    );
    expect(buildWeComMarkdownFilename("2026-12-08 市场日报.md", "2026-12-08")).toBe(
      "2026-12-08 市场日报.md",
    );

    const summary = buildWeComFileSummaryMarkdown({
      title: "2026年12月 通用行业月报",
      reportType: "monthly",
      periodKey: "manual:monthly:2026-12-07-183742",
      sourceCount: 12,
      documentCount: 86,
      markdown:
        "# 2026年12月 通用行业月报\n\n> 统计周期：2026-12\n\n## 一、核心动态\n- 头部益生菌企业公布新产能落地计划并扩大临床验证投入。\n- 行业监管标准进一步收紧，推动原料溯源透明化。",
    });
    expect(summary).toContain("### 📄 2026年12月 通用行业月报");
    expect(summary).toContain("**类型**：月报");
    expect(summary).toContain("12 个来源 / 86 篇文章");
    expect(summary).toContain("头部益生菌企业公布新产能落地计划");
    expect(summary).not.toContain("manual:");
  });

  test("sendMarkdownFile uploads .md media, sends summary card first, then msgtype=file", async () => {
    let lastWs: MockWeComWs | null = null;
    const service = WeComBotService.createForTesting({
      wsFactory: () => {
        lastWs = new MockWeComWs((ws, frame) => {
          const reqId = (frame.headers as { req_id?: string })?.req_id ?? "";
          if (frame.cmd === "aibot_subscribe") {
            ws.emitMessage({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
          } else if (frame.cmd === "aibot_upload_media_init") {
            ws.emitMessage({
              headers: { req_id: reqId },
              errcode: 0,
              errmsg: "ok",
              body: { upload_id: "upl_001" },
            });
          } else if (frame.cmd === "aibot_upload_media_chunk") {
            ws.emitMessage({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
          } else if (frame.cmd === "aibot_upload_media_finish") {
            ws.emitMessage({
              headers: { req_id: reqId },
              errcode: 0,
              errmsg: "ok",
              body: { type: "file", media_id: "med_xyz_999" },
            });
          } else if (frame.cmd === "aibot_send_msg") {
            ws.emitMessage({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
          }
        });
        return lastWs;
      },
    });

    const result = await service.sendMarkdownFile({
      botId: "aib_file_1",
      secret: "sec_file_1",
      chatId: "0073",
      title: "市场情报日报",
      reportType: "daily",
      periodKey: "2026-12-08",
      sourceCount: 8,
      documentCount: 24,
      markdown: "## 核心要点\n\n今日重点动态一：国内益生菌临床研究迎来多项政策利好。",
    });

    expect(result.mediaId).toBe("med_xyz_999");
    expect(result.filename).toBe("2026-12-08 市场情报日报.md");
    expect(lastWs!.closed).toBe(true);
    expect(lastWs!.sentFrames.map((f) => f.cmd)).toEqual([
      "aibot_subscribe",
      "aibot_upload_media_init",
      "aibot_upload_media_chunk",
      "aibot_upload_media_finish",
      "aibot_send_msg",
      "aibot_send_msg",
    ]);

    const chunkBody = lastWs!.sentFrames[2].body as { base64_data: string };
    const decoded = Buffer.from(chunkBody.base64_data, "base64").toString("utf8");
    expect(decoded).toContain("# 市场情报日报");
    expect(decoded).toContain("## 核心要点");

    // Frame 4: short summary markdown card
    expect(lastWs!.sentFrames[4]).toMatchObject({
      cmd: "aibot_send_msg",
      body: {
        chatid: "0073",
        msgtype: "markdown",
      },
    });
    const summaryBody = lastWs!.sentFrames[4].body as { markdown: { content: string } };
    expect(summaryBody.markdown.content).toContain("### 📄 市场情报日报");
    expect(summaryBody.markdown.content).toContain("8 个来源 / 24 篇文章");

    // Frame 5: .md file attachment right below summary
    expect(lastWs!.sentFrames[5]).toMatchObject({
      cmd: "aibot_send_msg",
      body: {
        chatid: "0073",
        msgtype: "file",
        file: { media_id: "med_xyz_999" },
      },
    });
  });

  test("DeliveryService delivers wecom reports as .md file by default and supports markdown mode", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return { rows: [], rowCount: 1 };
      }),
    };
    const settings = {
      getTenantDelivery: jest.fn(async () => ({
        smtpHost: "",
        smtpPort: 465,
        smtpSecure: true,
        smtpUser: "",
        smtpPassword: "",
        mailFrom: "",
        webhookUrl: "",
        webhookBearerToken: "",
        wecomBotId: "aib_tenant_1",
        wecomBotSecret: "sec_tenant_1",
        wecomDefaultChatId: "0073",
        wecomSendMode: "file" as const,
      })),
    };
    const wecomBot = {
      sendMarkdown: jest.fn(async () => ({ chunks: 1 })),
      sendMarkdownFile: jest.fn(async () => ({
        mediaId: "med_1",
        filename: "2026-12-07 市场日报.md",
        size: 120,
      })),
    };

    const delivery = new DeliveryService(db as never, settings as never, wecomBot as never);
    const results = await delivery.deliver(
      {
        id: "rpt_1",
        tenant_id: "tnt_1",
        title: "2026-12-07 市场日报",
        content_markdown: "今日研报正文",
        report_type: "daily",
        period_key: "2026-12-07",
        source_count: 6,
        document_count: 18,
      },
      ["wecom"],
      [],
      "tnt_1",
    );

    expect(results).toEqual([{ channel: "wecom", recipient: "0073", status: "delivered" }]);
    expect(wecomBot.sendMarkdownFile).toHaveBeenCalledWith({
      botId: "aib_tenant_1",
      secret: "sec_tenant_1",
      chatId: "0073",
      title: "2026-12-07 市场日报",
      reportType: "daily",
      periodKey: "2026-12-07",
      sourceCount: 6,
      documentCount: 18,
      markdown: "今日研报正文",
    });
    expect(wecomBot.sendMarkdown).not.toHaveBeenCalled();
    expect(queries.some((q) => q.sql.includes("UPDATE reports SET status=$2") && q.params[1] === "sent")).toBe(true);
  });
});
