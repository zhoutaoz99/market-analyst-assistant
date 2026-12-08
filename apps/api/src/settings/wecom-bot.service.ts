import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
} from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { WebSocket as WsClient, type RawData } from "ws";

export const WECOM_QR_GENERATE_URL = "https://work.weixin.qq.com/ai/qc/generate";
export const WECOM_QR_POLL_URL = "https://work.weixin.qq.com/ai/qc/query_result";
export const WECOM_AIBOT_WS_URL = "wss://openws.work.weixin.qq.com";
export const WECOM_MARKDOWN_MAX_BYTES = 19000;
export const WECOM_CHUNK_INTERVAL_MS = 2600;
export const WECOM_MEDIA_CHUNK_BYTES = 512 * 1024;
export const WECOM_MEDIA_MAX_CHUNKS = 100;
export const WECOM_BACKGROUND_LISTEN_DEFAULT_MS = 5 * 60 * 1000;
export const WECOM_HEARTBEAT_INTERVAL_MS = 30_000;

const SCODE_PATTERN = /^[a-zA-Z0-9_.-]{1,256}$/;

export interface WeComQrGenerateResult {
  scode: string;
  authUrl: string;
}

export interface WeComQrPollResult {
  status: string;
  botId?: string;
  secret?: string;
  reason?: string;
}

export interface WeComSendMarkdownOptions {
  botId: string;
  secret: string;
  chatId: string;
  title?: string;
  markdown: string;
  wsUrl?: string;
  timeoutMs?: number;
}

export interface WeComSendMarkdownFileOptions {
  botId: string;
  secret: string;
  chatId: string;
  title?: string;
  reportType?: string;
  periodKey?: string;
  sourceCount?: number;
  documentCount?: number;
  filename?: string;
  markdown: string;
  /** Optional custom short intro sent right before the .md file attachment. */
  summaryMarkdown?: string;
  /** Whether to send a short title + excerpt intro before the .md file (default: true). */
  includeSummary?: boolean;
  wsUrl?: string;
  timeoutMs?: number;
}

export interface WeComCaptureRecipientOptions {
  botId: string;
  secret: string;
  workspaceName?: string;
  wsUrl?: string;
  timeoutMs?: number;
}

export interface WeComCaptureRecipientResult {
  captured: boolean;
  userId?: string;
  chatType?: string;
  message: string;
}

export type WeComActivationState = "idle" | "listening" | "captured" | "timeout" | "error";

export interface WeComActivationStatus {
  state: WeComActivationState;
  botId?: string;
  userId?: string;
  startedAt?: string;
  expiresAt?: string;
  message?: string;
}

export interface WeComBackgroundListenOptions {
  tenantId: string;
  botId: string;
  secret: string;
  workspaceName?: string;
  wsUrl?: string;
  durationMs?: number;
  heartbeatIntervalMs?: number;
  onCaptured: (userId: string) => Promise<void>;
}

interface WsFrame {
  cmd?: string;
  headers?: { req_id?: string };
  body?: Record<string, unknown>;
  errcode?: number;
  errmsg?: string;
}

interface InboundCaptureInfo {
  userId: string;
  chatType: string;
  kind: "message" | "enter_chat" | "event";
  reqId?: string;
}

interface ActiveBackgroundListener {
  tenantId: string;
  botId: string;
  ws: WeComWsLike | null;
  heartbeatTimer: NodeJS.Timeout | null;
  expireTimer: NodeJS.Timeout | null;
  stopped: boolean;
  stop: (reason?: string) => void;
}

export interface WeComWsLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(type: "close", listener: (event: { code?: number; reason?: string }) => void): void;
}

export type WeComWsFactory = (url: string) => WeComWsLike;

export function getWeComPlatCode(platform: NodeJS.Platform = process.platform): number {
  if (platform === "darwin") return 1;
  if (platform === "win32") return 2;
  if (platform === "linux") return 3;
  return 0;
}

export function generateWeComReqId(prefix: string): string {
  return `${prefix}_${Date.now()}_${randomBytes(4).toString("hex")}`;
}

export function parseWeComChatIds(raw: string | string[] | undefined | null): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,，;；|\s]+/)
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of list) {
    const cleaned = String(item ?? "").trim();
    if (!cleaned || cleaned.includes("@") || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

const CLEAN_PERIOD_KEY_PATTERN = /^\d{4}(?:-(?:\d{2}(?:-\d{2})?|W\d{1,2}|Q[1-4]))?$/i;

const REPORT_TYPE_ZH: Record<string, string> = {
  daily: "日报",
  weekly: "周报",
  monthly: "月报",
  quarterly: "季报",
  yearly: "年报",
};

export function normalizeDisplayPeriodKey(periodKey?: string): string {
  const raw = (periodKey ?? "").trim();
  if (!raw || raw.toLowerCase().startsWith("manual:")) return "";
  return CLEAN_PERIOD_KEY_PATTERN.test(raw) ? raw : "";
}

export function buildWeComMarkdownFilename(title?: string, periodKey?: string): string {
  const cleanPart = (value: string) =>
    value
      .replace(/[\\/:*?"<>|\r\n\t\x00-\x1f]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  const cleanedTitle = cleanPart(title ?? "").replace(/\.md$/i, "").trim();
  const displayPeriod = normalizeDisplayPeriodKey(periodKey);
  let base = cleanedTitle || "市场情报研报";
  if (displayPeriod && !base.includes(displayPeriod)) {
    const yearMatch = displayPeriod.match(/^(\d{4})/);
    const alreadyHasDateLikeTitle = Boolean(yearMatch && base.includes(yearMatch[1]));
    if (!alreadyHasDateLikeTitle) {
      base = `${displayPeriod} ${base}`;
    }
  }
  // Keep filename comfortably within WeCom's media filename limit
  const chars = Array.from(base);
  if (chars.length > 72) {
    base = chars.slice(0, 72).join("").trim();
  }
  return `${base || "市场情报研报"}.md`;
}

export function extractWeComSummaryLines(markdown: string, maxLines = 3, maxChars = 220): string[] {
  if (!markdown) return [];
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

  const lines: string[] = [];
  let totalChars = 0;

  for (const rawLine of stripped.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // Skip markdown headings, horizontal rules, tables, and blockquotes that look like metadata
    if (/^#{1,6}\s+/.test(trimmed)) continue;
    if (/^[-*_]{3,}$/.test(trimmed)) continue;
    if (/^\|.*\|$/.test(trimmed)) continue;

    const cleaned = trimmed
      .replace(/^>\s*/, "")
      .replace(/^[-*•+]\s+/, "")
      .replace(/^\d+[.)、]\s*/, "")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/[*_~]/g, "")
      .replace(/\s+/g, " ")
      .trim();

    if (cleaned.length < 8) continue;
    if (/^(统计周期|生成时间|覆盖范围|报告周期|报告类型|发布时间|时间范围)\s*[:：]/.test(cleaned)) {
      continue;
    }

    const remaining = maxChars - totalChars;
    if (remaining < 16) break;
    const item = cleaned.length > Math.min(90, remaining)
      ? `${cleaned.slice(0, Math.min(90, remaining)).trim()}…`
      : cleaned;
    lines.push(item);
    totalChars += item.length;
    if (lines.length >= maxLines || totalChars >= maxChars) break;
  }

  return lines;
}

export function buildWeComFileSummaryMarkdown(options: {
  title?: string;
  reportType?: string;
  periodKey?: string;
  sourceCount?: number;
  documentCount?: number;
  markdown: string;
}): string {
  const title = options.title?.trim() || "市场情报研报";
  const metaParts: string[] = [];
  const typeLabel = options.reportType ? REPORT_TYPE_ZH[options.reportType] : "";
  if (typeLabel) metaParts.push(`**类型**：${typeLabel}`);
  const displayPeriod = normalizeDisplayPeriodKey(options.periodKey);
  if (displayPeriod) metaParts.push(`**周期**：${displayPeriod}`);
  if (typeof options.sourceCount === "number" && options.sourceCount > 0) {
    const docText =
      typeof options.documentCount === "number" && options.documentCount > 0
        ? ` / ${options.documentCount} 篇文章`
        : "";
    metaParts.push(`**覆盖**：${options.sourceCount} 个来源${docText}`);
  } else if (typeof options.documentCount === "number" && options.documentCount > 0) {
    metaParts.push(`**覆盖**：${options.documentCount} 篇文章`);
  }

  const excerptLines = extractWeComSummaryLines(options.markdown);
  const sections: string[] = [`### 📄 ${title}`];
  if (metaParts.length) {
    sections.push(`> ${metaParts.join(" · ")}`);
  }
  if (excerptLines.length) {
    sections.push(
      `**核心导读**\n${excerptLines.map((line) => `- ${line}`).join("\n")}`,
    );
  }
  sections.push("📎 完整研报已打包为下方 Markdown 文档，点击即可查看全文。");
  return sections.join("\n\n");
}

export function buildWeComMarkdownDocument(title: string | undefined, markdown: string): Buffer {
  const normalizedTitle = title?.trim() ?? "";
  const body = markdown.trim();
  const full = normalizedTitle && !body.startsWith(`# ${normalizedTitle}`)
    ? `# ${normalizedTitle}\n\n${body}`
    : body || (normalizedTitle ? `# ${normalizedTitle}` : "");
  const content = full.endsWith("\n") ? full : `${full}\n`;
  // WeCom temporary media upload requires at least 5 bytes.
  const padded = Buffer.byteLength(content, "utf8") < 5 ? `${content}     ` : content;
  return Buffer.from(padded, "utf8");
}

export function splitWeComMarkdown(
  title: string | undefined,
  markdown: string,
  maxBytes = WECOM_MARKDOWN_MAX_BYTES,
): string[] {
  const normalizedTitle = title?.trim() ?? "";
  const body = markdown.trim();
  const full = normalizedTitle && !body.startsWith(`# ${normalizedTitle}`)
    ? `# ${normalizedTitle}\n\n${body}`
    : body || (normalizedTitle ? `# ${normalizedTitle}` : "");

  if (!full) return [];
  if (Buffer.byteLength(full, "utf8") <= maxBytes) {
    return [full];
  }

  // Reserve room for multi-part header such as "# Title（1/10）\n\n"
  const headerPrefix = normalizedTitle ? `# ${normalizedTitle}` : "# 研报推送";
  const reserveBytes = Buffer.byteLength(`${headerPrefix}（99/99）\n\n`, "utf8") + 16;
  const chunkLimit = Math.max(400, maxBytes - reserveBytes);

  const rawChunks: string[] = [];
  const paragraphs = body.split(/\n{2,}/);
  let current = "";

  const flush = () => {
    if (current.trim()) {
      rawChunks.push(current.trim());
    }
    current = "";
  };

  for (const paragraph of paragraphs) {
    const piece = paragraph.trim();
    if (!piece) continue;
    const candidate = current ? `${current}\n\n${piece}` : piece;
    if (Buffer.byteLength(candidate, "utf8") <= chunkLimit) {
      current = candidate;
      continue;
    }

    flush();
    if (Buffer.byteLength(piece, "utf8") <= chunkLimit) {
      current = piece;
      continue;
    }

    // Split oversized paragraph by single newline, then by safe UTF-8 character boundary.
    const lines = piece.split("\n");
    for (const line of lines) {
      const lineCandidate = current ? `${current}\n${line}` : line;
      if (Buffer.byteLength(lineCandidate, "utf8") <= chunkLimit) {
        current = lineCandidate;
        continue;
      }
      flush();
      if (Buffer.byteLength(line, "utf8") <= chunkLimit) {
        current = line;
        continue;
      }
      for (const slice of splitStringByUtf8Bytes(line, chunkLimit)) {
        rawChunks.push(slice);
      }
    }
  }
  flush();

  if (rawChunks.length <= 1) {
    return rawChunks.length ? rawChunks : [sliceUtf8Bytes(full, maxBytes)];
  }

  return rawChunks.map(
    (chunk, index) => `${headerPrefix}（${index + 1}/${rawChunks.length}）\n\n${chunk}`,
  );
}

function splitStringByUtf8Bytes(text: string, maxBytes: number): string[] {
  const chunks: string[] = [];
  let acc = "";
  let accBytes = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (accBytes + chBytes > maxBytes && acc) {
      chunks.push(acc);
      acc = ch;
      accBytes = chBytes;
    } else {
      acc += ch;
      accBytes += chBytes;
    }
  }
  if (acc) chunks.push(acc);
  return chunks;
}

function sliceUtf8Bytes(text: string, maxBytes: number): string {
  return splitStringByUtf8Bytes(text, maxBytes)[0] ?? "";
}

function extractInboundCapture(frame: WsFrame): InboundCaptureInfo | null {
  const cmd = frame.cmd ?? "";
  if (cmd !== "aibot_msg_callback" && cmd !== "aibot_event_callback") return null;
  const body = frame.body ?? {};
  const from = (body.from as Record<string, unknown> | undefined) ?? {};
  const userId = String(from.userid ?? from.user_id ?? "").trim();
  if (!userId) return null;
  const chatType = String(body.chattype ?? "single");
  const reqId = frame.headers?.req_id?.trim() || undefined;
  if (cmd === "aibot_msg_callback") {
    return { userId, chatType, kind: "message", reqId };
  }
  const event = (body.event as Record<string, unknown> | undefined) ?? {};
  const eventType = String(event.eventtype ?? "");
  if (eventType === "disconnected_event") return null;
  return {
    userId,
    chatType,
    kind: eventType === "enter_chat" ? "enter_chat" : "event",
    reqId,
  };
}

function buildWelcomePromptText(workspaceName?: string): string {
  const workspaceLabel = workspaceName ? `「${workspaceName}」` : "";
  return `👋 您好！市场情报助手${workspaceLabel}已连线成功。请在此窗口发送“1”，以开通企业微信主动推送权限并完成最终激活。`;
}

function buildConfirmationText(userId: string, workspaceName?: string): string {
  const workspaceLabel = workspaceName ? `「${workspaceName}」` : "";
  return `✅ 激活成功！已绑定市场情报助手${workspaceLabel}（接收人：${userId}）并开通主动推送权限。后续市场研报将直接私聊推送至此窗口。`;
}

function rawWsDataToString(data: RawData | unknown): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) {
    return Buffer.concat(data.map((chunk) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))).toString("utf8");
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString("utf8");
  }
  return String(data ?? "");
}

function extractWsErrorDetail(event: unknown): string {
  if (event instanceof Error) return event.message;
  if (event && typeof event === "object") {
    const obj = event as { message?: unknown; error?: { message?: unknown } };
    if (typeof obj.error?.message === "string" && obj.error.message.trim()) {
      return obj.error.message.trim();
    }
    if (typeof obj.message === "string" && obj.message.trim()) {
      return obj.message.trim();
    }
  }
  return "";
}

/**
 * Use the `ws` package instead of Node.js built-in undici WebSocket because
 * WeCom's `Wwebsvr` gateway handshake triggers undici's strict
 * `failWebsocketConnection` rejection while standard `ws` connects cleanly.
 */
function createNodeWeComWs(url: string): WeComWsLike {
  const socket = new WsClient(url, { handshakeTimeout: 12_000 });
  let closedManually = false;

  return {
    get readyState() {
      return socket.readyState;
    },
    send(data: string) {
      socket.send(data);
    },
    close(code?: number, reason?: string) {
      closedManually = true;
      try {
        if (socket.readyState === WsClient.CONNECTING) {
          socket.terminate();
        } else if (socket.readyState === WsClient.OPEN) {
          socket.close(code ?? 1000, reason);
        }
      } catch {
        // ignore close errors during teardown
      }
    },
    addEventListener(type: string, listener: (event: any) => void) {
      if (type === "open") {
        socket.on("open", () => listener(undefined));
      } else if (type === "message") {
        socket.on("message", (data: RawData) => listener({ data: rawWsDataToString(data) }));
      } else if (type === "error") {
        socket.on("error", (err: Error) => {
          if (closedManually) return;
          listener({ error: err, message: err.message });
        });
      } else if (type === "close") {
        socket.on("close", (code: number, reason: Buffer) =>
          listener({ code, reason: reason?.toString("utf8") || "" }),
        );
      }
    },
  };
}

@Injectable()
export class WeComBotService implements OnModuleDestroy {
  private readonly logger = new Logger(WeComBotService.name);
  private readonly botQueues = new Map<string, Promise<unknown>>();
  private readonly backgroundListeners = new Map<string, ActiveBackgroundListener>();
  private readonly activationStatuses = new Map<string, WeComActivationStatus>();
  private readonly wsFactory: WeComWsFactory;
  private readonly fetchImpl: typeof fetch;

  constructor() {
    this.wsFactory = (url: string) => createNodeWeComWs(url);
    this.fetchImpl = (...args) => fetch(...args);
  }

  onModuleDestroy(): void {
    for (const listener of [...this.backgroundListeners.values()]) {
      listener.stop("service_shutdown");
    }
    this.backgroundListeners.clear();
  }

  /** Used by unit tests to inject deterministic WebSocket and fetch implementations. */
  static createForTesting(deps: { wsFactory?: WeComWsFactory; fetchImpl?: typeof fetch }): WeComBotService {
    const instance = new WeComBotService();
    if (deps.wsFactory) {
      (instance as unknown as { wsFactory: WeComWsFactory }).wsFactory = deps.wsFactory;
    }
    if (deps.fetchImpl) {
      (instance as unknown as { fetchImpl: typeof fetch }).fetchImpl = deps.fetchImpl;
    }
    return instance;
  }

  async generateQrCode(): Promise<WeComQrGenerateResult> {
    const plat = getWeComPlatCode();
    const url = `${WECOM_QR_GENERATE_URL}?source=market_analyst&plat=${plat}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      throw new BadGatewayException(
        `请求企业微信二维码接口失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok) {
      throw new BadGatewayException(`企业微信二维码接口返回 HTTP ${response.status}`);
    }
    const payload = (await response.json()) as { data?: { scode?: unknown; auth_url?: unknown } };
    const scode = typeof payload?.data?.scode === "string" ? payload.data.scode.trim() : "";
    const authUrl = typeof payload?.data?.auth_url === "string" ? payload.data.auth_url.trim() : "";
    if (!scode || !authUrl) {
      throw new BadGatewayException("企业微信二维码接口返回数据不完整");
    }
    return { scode, authUrl };
  }

  async pollQrCode(scode: string): Promise<WeComQrPollResult> {
    const cleaned = String(scode ?? "").trim();
    if (!SCODE_PATTERN.test(cleaned)) {
      throw new BadRequestException("无效的扫码会话码（scode）");
    }
    const url = `${WECOM_QR_POLL_URL}?scode=${encodeURIComponent(cleaned)}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        signal: AbortSignal.timeout(10000),
      });
    } catch (error) {
      throw new BadGatewayException(
        `查询企业微信扫码状态失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok) {
      throw new BadGatewayException(`企业微信扫码轮询返回 HTTP ${response.status}`);
    }
    const payload = (await response.json()) as {
      data?: {
        status?: unknown;
        bot_info?: { botid?: unknown; secret?: unknown };
      };
    };
    const inner = payload?.data ?? {};
    const status = typeof inner.status === "string" ? inner.status : "pending";
    if (status === "success") {
      const botId = typeof inner.bot_info?.botid === "string" ? inner.bot_info.botid.trim() : "";
      const secret = typeof inner.bot_info?.secret === "string" ? inner.bot_info.secret.trim() : "";
      if (!botId || !secret) {
        return {
          status: "error",
          reason: "扫码已确认，但企业微信未返回完整的 Bot ID / Secret",
        };
      }
      return { status: "success", botId, secret };
    }
    return { status };
  }

  /**
   * Return current silent background recipient-activation status for a tenant.
   */
  getBackgroundListenerStatus(tenantId: string): WeComActivationStatus {
    return this.activationStatuses.get(tenantId) ?? { state: "idle" };
  }

  /**
   * Stop any active background listener for a specific tenant.
   */
  stopBackgroundListenerForTenant(tenantId: string, clearStatus = false): void {
    const active = this.backgroundListeners.get(tenantId);
    if (active) {
      active.stop("stopped_by_tenant");
    }
    if (clearStatus) {
      this.activationStatuses.delete(tenantId);
    } else {
      const curr = this.activationStatuses.get(tenantId);
      if (curr?.state === "listening") {
        this.activationStatuses.set(tenantId, { state: "idle" });
      }
    }
  }

  /**
   * Stop any active background listener sharing the same bot_id so active sends
   * do not get disconnected by WeCom's single-connection-per-bot policy.
   */
  stopBackgroundListenersForBot(botId: string): void {
    const cleaned = botId.trim();
    if (!cleaned) return;
    for (const listener of [...this.backgroundListeners.values()]) {
      if (listener.botId === cleaned) {
        listener.stop("preempted_by_send");
      }
    }
  }

  /**
   * Start a non-blocking background WebSocket listener immediately after QR scan
   * (imitating wec-work): as soon as the user opens the newly created bot chat
   * (enter_chat) or sends any message, automatically capture their userid,
   * reply a confirmation, persist it via onCaptured, and close cleanly.
   */
  startBackgroundRecipientListener(options: WeComBackgroundListenOptions): WeComActivationStatus {
    const tenantId = options.tenantId;
    const botId = options.botId.trim();
    const secret = options.secret.trim();
    if (!botId || !secret) {
      throw new BadRequestException("缺少企业微信 Bot ID 或 Secret，无法启动自动激活监听");
    }

    this.stopBackgroundListenerForTenant(tenantId);
    this.stopBackgroundListenersForBot(botId);

    const durationMs = Math.max(10_000, Math.min(options.durationMs ?? WECOM_BACKGROUND_LISTEN_DEFAULT_MS, 15 * 60 * 1000));
    const heartbeatMs = Math.max(5_000, options.heartbeatIntervalMs ?? WECOM_HEARTBEAT_INTERVAL_MS);
    const now = Date.now();
    const initialStatus: WeComActivationStatus = {
      state: "listening",
      botId,
      startedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + durationMs).toISOString(),
      message:
        "后台已自动开启静默监听：请在企业微信打开刚创建的机器人并发送“1”，即可同步完成账号绑定与主动推送授权。",
    };
    this.activationStatuses.set(tenantId, initialStatus);

    const wsUrl = options.wsUrl || WECOM_AIBOT_WS_URL;
    let ws: WeComWsLike;
    try {
      ws = this.wsFactory(wsUrl);
    } catch (error) {
      const errStatus: WeComActivationStatus = {
        state: "error",
        botId,
        message: error instanceof Error ? error.message : String(error),
      };
      this.activationStatuses.set(tenantId, errStatus);
      return errStatus;
    }

    const session: ActiveBackgroundListener = {
      tenantId,
      botId,
      ws,
      heartbeatTimer: null,
      expireTimer: null,
      stopped: false,
      stop: () => undefined,
    };

    let capturedHandled = false;
    const authReqId = generateWeComReqId("aibot_subscribe");
    const pendingReplyAcks = new Map<string, () => void>();

    const cleanup = (nextStatus?: WeComActivationStatus) => {
      if (session.stopped) return;
      session.stopped = true;
      if (session.heartbeatTimer) {
        clearInterval(session.heartbeatTimer);
        session.heartbeatTimer = null;
      }
      if (session.expireTimer) {
        clearTimeout(session.expireTimer);
        session.expireTimer = null;
      }
      for (const resolve of pendingReplyAcks.values()) resolve();
      pendingReplyAcks.clear();
      if (this.backgroundListeners.get(tenantId) === session) {
        this.backgroundListeners.delete(tenantId);
      }
      if (nextStatus) {
        this.activationStatuses.set(tenantId, nextStatus);
      }
      if (session.ws) {
        const targetWs = session.ws;
        session.ws = null;
        try {
          targetWs.close(1000, "done");
        } catch {
          // ignore close errors
        }
      }
    };

    session.stop = () => cleanup();
    this.backgroundListeners.set(tenantId, session);

    session.expireTimer = setTimeout(() => {
      cleanup({
        state: "timeout",
        botId,
        startedAt: initialStatus.startedAt,
        expiresAt: initialStatus.expiresAt,
        message: "自动激活等待已超时，请点击「继续等待激活」，并在企业微信向机器人发送“1”。",
      });
    }, durationMs);

    ws.addEventListener("open", () => {
      if (session.stopped) return;
      try {
        ws.send(
          JSON.stringify({
            cmd: "aibot_subscribe",
            headers: { req_id: authReqId },
            body: { bot_id: botId, secret },
          }),
        );
      } catch (error) {
        cleanup({
          state: "error",
          botId,
          message: `发送企业微信认证帧失败：${error instanceof Error ? error.message : String(error)}`,
        });
      }
    });

    ws.addEventListener("message", (event) => {
      if (session.stopped) return;
      const raw = typeof event.data === "string" ? event.data : String(event.data ?? "");
      let frame: WsFrame;
      try {
        frame = JSON.parse(raw) as WsFrame;
      } catch {
        return;
      }
      const cmd = frame.cmd ?? "";
      const reqId = frame.headers?.req_id ?? "";

      // Auth ACK
      if (!cmd && reqId === authReqId) {
        const errcode = typeof frame.errcode === "number" ? frame.errcode : -1;
        if (errcode !== 0) {
          cleanup({
            state: "error",
            botId,
            message: `企业微信机器人认证失败（errcode=${errcode}）：${frame.errmsg || "请重新扫码绑定"}`,
          });
          return;
        }
        if (session.heartbeatTimer) clearInterval(session.heartbeatTimer);
        session.heartbeatTimer = setInterval(() => {
          if (session.stopped || !session.ws) return;
          try {
            session.ws.send(
              JSON.stringify({
                cmd: "ping",
                headers: { req_id: generateWeComReqId("ping") },
              }),
            );
          } catch {
            // close handler will handle teardown
          }
        }, heartbeatMs);
        return;
      }

      // Reply confirmation ACK
      if (!cmd && reqId && pendingReplyAcks.has(reqId)) {
        const done = pendingReplyAcks.get(reqId)!;
        pendingReplyAcks.delete(reqId);
        done();
        return;
      }

      // Server notified another client took over this bot_id
      if (cmd === "aibot_event_callback") {
        const ev = (frame.body?.event as Record<string, unknown> | undefined) ?? {};
        if (ev.eventtype === "disconnected_event") {
          cleanup({
            state: "error",
            botId,
            message: "该机器人已在其他连接上线，自动激活监听已停止。如需重新激活请点击「继续等待激活」。",
          });
          return;
        }
      }

      // When the user only opens the chat (enter_chat), WeCom has NOT yet unlocked
      // proactive `aibot_send_msg` delivery (which requires an actual user message to
      // avoid errcode=846607). Reply a clear welcome prompt and keep listening until
      // the user actually sends a message.
      const inbound = extractInboundCapture(frame);
      if (!inbound || capturedHandled) return;

      if (inbound.kind === "enter_chat") {
        if (inbound.reqId) {
          const welcomeText = buildWelcomePromptText(options.workspaceName);
          try {
            ws.send(
              JSON.stringify({
                cmd: "aibot_respond_welcome_msg",
                headers: { req_id: inbound.reqId },
                body: { msgtype: "text", text: { content: welcomeText } },
              }),
            );
          } catch {
            // ignore transient welcome send errors
          }
        }
        this.activationStatuses.set(tenantId, {
          ...initialStatus,
          message:
            "检测到您已打开机器人窗口！请在企业微信里向机器人发送“1”，以开通主动推送权限并完成激活。",
        });
        return;
      }

      if (inbound.kind !== "message") return;
      capturedHandled = true;

      void (async () => {
        const confirmText = buildConfirmationText(inbound.userId, options.workspaceName);
        const replyAckPromise = this.trySendActivationConfirmation(
          ws,
          inbound,
          confirmText,
          pendingReplyAcks,
        );

        try {
          await options.onCaptured(inbound.userId);
        } catch (error) {
          this.logger.error(
            `Failed to persist captured WeCom userId=${inbound.userId} for tenant=${tenantId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          cleanup({
            state: "error",
            botId,
            message: `已识别到企微账号 ${inbound.userId}，但保存配置失败，请重试。`,
          });
          return;
        }

        // Wait briefly for WeCom to ACK the confirmation message before closing WS.
        await waitWithTimeout(replyAckPromise, 1500);

        cleanup({
          state: "captured",
          botId,
          userId: inbound.userId,
          startedAt: initialStatus.startedAt,
          message: `已自动识别企业微信接收人（${inbound.userId}）并完成互动授权`,
        });
      })();
    });

    ws.addEventListener("error", (event) => {
      if (session.stopped || capturedHandled) return;
      const detail = extractWsErrorDetail(event);
      this.logger.warn(`WeCom background listener WebSocket error (botId=${botId}): ${detail || "unknown"}`);
      cleanup({
        state: "error",
        botId,
        message: detail
          ? `连接企业微信网关异常（${detail}），请点击「继续等待激活」重试。`
          : "连接企业微信网关异常，请点击「继续等待激活」重试。",
      });
    });

    ws.addEventListener("close", () => {
      if (session.stopped || capturedHandled) return;
      cleanup({
        state: "timeout",
        botId,
        message: "企业微信后台监听连接已断开，请点击「继续等待激活」重试。",
      });
    });

    return initialStatus;
  }

  /**
   * Connect to WeCom AI Bot WebSocket, authenticate, send markdown (auto-chunked
   * when exceeding 4096 bytes), wait for server ACKs, and close cleanly.
   */
  async sendMarkdown(options: WeComSendMarkdownOptions): Promise<{ chunks: number }> {
    const botId = options.botId.trim();
    const secret = options.secret.trim();
    const chatId = options.chatId.trim();
    if (!botId || !secret) {
      throw new Error("本工作空间尚未绑定企业微信 AI 机器人（缺少 Bot ID 或 Secret）");
    }
    if (!chatId) {
      throw new Error("未指定企业微信接收人 UserID");
    }
    const chunks = splitWeComMarkdown(options.title, options.markdown);
    if (!chunks.length) {
      throw new Error("推送内容为空");
    }

    return this.runExclusiveForBot(botId, async () => {
      // Ensure no silent background activation listener holds a competing WS for this bot_id.
      this.stopBackgroundListenersForBot(botId);

      return this.withAuthenticatedWs(
        {
          botId,
          secret,
          wsUrl: options.wsUrl || WECOM_AIBOT_WS_URL,
          timeoutMs: options.timeoutMs ?? 20000,
        },
        async (session) => {
          for (let index = 0; index < chunks.length; index += 1) {
            await session.sendAndWaitAck(
              "aibot_send_msg",
              {
                chatid: chatId,
                msgtype: "markdown",
                markdown: { content: chunks[index] },
              },
              10000,
            );
            if (index + 1 < chunks.length) {
              await delay(WECOM_CHUNK_INTERVAL_MS);
            }
          }
          return { chunks: chunks.length };
        },
      );
    });
  }

  /**
   * Upload a full Markdown report as a `.md` temporary media file via WeCom AI Bot
   * WebSocket (`aibot_upload_media_init` -> `chunk` -> `finish`) and deliver it
   * cleanly as a file attachment (`msgtype: "file"`) without flooding the chat.
   */
  async sendMarkdownFile(
    options: WeComSendMarkdownFileOptions,
  ): Promise<{ mediaId: string; filename: string; size: number }> {
    const botId = options.botId.trim();
    const secret = options.secret.trim();
    const chatId = options.chatId.trim();
    if (!botId || !secret) {
      throw new Error("本工作空间尚未绑定企业微信 AI 机器人（缺少 Bot ID 或 Secret）");
    }
    if (!chatId) {
      throw new Error("未指定企业微信接收人 UserID");
    }
    if (!options.markdown?.trim() && !options.title?.trim()) {
      throw new Error("推送内容为空");
    }

    const fileData = buildWeComMarkdownDocument(options.title, options.markdown ?? "");
    const totalSize = fileData.length;
    const totalChunks = Math.max(1, Math.ceil(totalSize / WECOM_MEDIA_CHUNK_BYTES));
    if (totalChunks > WECOM_MEDIA_MAX_CHUNKS) {
      throw new Error(`研报文件过大（${totalSize} 字节），超过企业微信单文件上限`);
    }
    const filename = options.filename?.trim()
      ? buildWeComMarkdownFilename(options.filename)
      : buildWeComMarkdownFilename(options.title, options.periodKey);
    const md5 = createHash("md5").update(fileData).digest("hex");

    return this.runExclusiveForBot(botId, async () => {
      this.stopBackgroundListenersForBot(botId);

      return this.withAuthenticatedWs(
        {
          botId,
          secret,
          wsUrl: options.wsUrl || WECOM_AIBOT_WS_URL,
          timeoutMs: options.timeoutMs ?? 25000,
        },
        async (session) => {
          // Step 1: Init chunked media upload
          const initRes = await session.sendAndWaitAck(
            "aibot_upload_media_init",
            {
              type: "file",
              filename,
              total_size: totalSize,
              total_chunks: totalChunks,
              md5,
            },
            15000,
          );
          const uploadId = String(initRes.body?.upload_id ?? "").trim();
          if (!uploadId) {
            throw new Error("企业微信上传文件初始化失败：未返回 upload_id");
          }

          // Step 2: Upload chunks sequentially (reports are typically 1 chunk)
          for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
            const start = chunkIndex * WECOM_MEDIA_CHUNK_BYTES;
            const end = Math.min(start + WECOM_MEDIA_CHUNK_BYTES, totalSize);
            const base64Data = fileData.subarray(start, end).toString("base64");

            let lastErr: unknown = null;
            for (let attempt = 0; attempt <= 2; attempt += 1) {
              try {
                await session.sendAndWaitAck(
                  "aibot_upload_media_chunk",
                  {
                    upload_id: uploadId,
                    chunk_index: chunkIndex,
                    base64_data: base64Data,
                  },
                  15000,
                );
                lastErr = null;
                break;
              } catch (err) {
                lastErr = err;
                if (attempt < 2) {
                  await delay(500 * (attempt + 1));
                }
              }
            }
            if (lastErr) {
              throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
            }
          }

          // Step 3: Finish upload to obtain media_id
          const finishRes = await session.sendAndWaitAck(
            "aibot_upload_media_finish",
            { upload_id: uploadId },
            15000,
          );
          const mediaId = String(finishRes.body?.media_id ?? "").trim();
          if (!mediaId) {
            throw new Error("企业微信上传文件完成失败：未返回 media_id");
          }

          // Step 4: Send short title + excerpt intro right before the file attachment
          const shouldSendSummary = options.includeSummary !== false;
          if (shouldSendSummary) {
            const summaryContent =
              options.summaryMarkdown?.trim() ||
              buildWeComFileSummaryMarkdown({
                title: options.title,
                reportType: options.reportType,
                periodKey: options.periodKey,
                sourceCount: options.sourceCount,
                documentCount: options.documentCount,
                markdown: options.markdown ?? "",
              });
            if (summaryContent) {
              await session.sendAndWaitAck(
                "aibot_send_msg",
                {
                  chatid: chatId,
                  msgtype: "markdown",
                  markdown: { content: summaryContent },
                },
                10000,
              );
              await delay(500);
            }
          }

          // Step 5: Deliver file message right below the summary card
          await session.sendAndWaitAck(
            "aibot_send_msg",
            {
              chatid: chatId,
              msgtype: "file",
              file: { media_id: mediaId },
            },
            10000,
          );

          return { mediaId, filename, size: totalSize };
        },
      );
    });
  }

  /**
   * One-shot blocking recipient capture helper (kept for compatibility & tests).
   */
  async captureRecipient(options: WeComCaptureRecipientOptions): Promise<WeComCaptureRecipientResult> {
    const botId = options.botId.trim();
    const secret = options.secret.trim();
    if (!botId || !secret) {
      throw new BadRequestException("请先扫码绑定企业微信 AI 机器人");
    }
    const waitMs = Math.max(5000, Math.min(options.timeoutMs ?? 45000, 90000));

    return this.runExclusiveForBot(botId, async () => {
      this.stopBackgroundListenersForBot(botId);

      return this.withAuthenticatedWs(
        {
          botId,
          secret,
          wsUrl: options.wsUrl || WECOM_AIBOT_WS_URL,
          timeoutMs: waitMs + 10000,
        },
        async (session) => {
          const captured = await session.waitForInboundUser(waitMs);
          if (!captured) {
            return {
              captured: false,
              message:
                "等待超时：请在企业微信通讯录「智能机器人」中点开刚创建的机器人，发送“1”后重试。",
            };
          }

          const confirmText = buildConfirmationText(captured.userId, options.workspaceName);
          try {
            if (captured.kind === "enter_chat" && captured.reqId) {
              await session.sendAndWaitAck(
                "aibot_respond_welcome_msg",
                {
                  msgtype: "text",
                  text: { content: confirmText },
                },
                5000,
                captured.reqId,
              );
            } else if (captured.kind === "message" && captured.reqId) {
              await session.sendAndWaitAck(
                "aibot_respond_msg",
                {
                  msgtype: "stream",
                  stream: {
                    id: generateWeComReqId("bind"),
                    finish: true,
                    content: confirmText,
                  },
                },
                5000,
                captured.reqId,
              );
            } else {
              await session.sendAndWaitAck(
                "aibot_send_msg",
                {
                  chatid: captured.userId,
                  msgtype: "markdown",
                  markdown: { content: confirmText },
                },
                5000,
              );
            }
          } catch (error) {
            this.logger.warn(
              `Captured WeCom userid=${captured.userId} but confirmation reply failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }

          return {
            captured: true,
            userId: captured.userId,
            chatType: captured.chatType,
            message: `已自动捕获企业微信接收人：${captured.userId}`,
          };
        },
      );
    });
  }

  private trySendActivationConfirmation(
    ws: WeComWsLike,
    inbound: InboundCaptureInfo,
    confirmText: string,
    pendingReplyAcks: Map<string, () => void>,
  ): Promise<void> {
    let cmd: string;
    let reqId: string;
    let body: Record<string, unknown>;

    if (inbound.kind === "enter_chat" && inbound.reqId) {
      cmd = "aibot_respond_welcome_msg";
      reqId = inbound.reqId;
      body = {
        msgtype: "text",
        text: { content: confirmText },
      };
    } else if (inbound.kind === "message" && inbound.reqId) {
      cmd = "aibot_respond_msg";
      reqId = inbound.reqId;
      body = {
        msgtype: "stream",
        stream: {
          id: generateWeComReqId("bind"),
          finish: true,
          content: confirmText,
        },
      };
    } else {
      cmd = "aibot_send_msg";
      reqId = generateWeComReqId("aibot_send_msg");
      body = {
        chatid: inbound.userId,
        msgtype: "markdown",
        markdown: { content: confirmText },
      };
    }

    return new Promise<void>((resolve) => {
      pendingReplyAcks.set(reqId, resolve);
      try {
        ws.send(JSON.stringify({ cmd, headers: { req_id: reqId }, body }));
      } catch {
        pendingReplyAcks.delete(reqId);
        resolve();
      }
    });
  }

  private async runExclusiveForBot<T>(botId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.botQueues.get(botId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.catch(() => undefined).then(() => gate);
    this.botQueues.set(botId, chained);

    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (this.botQueues.get(botId) === chained) {
        this.botQueues.delete(botId);
      }
    }
  }

  private async withAuthenticatedWs<T>(
    config: { botId: string; secret: string; wsUrl: string; timeoutMs: number },
    fn: (session: {
      sendAndWaitAck: (
        cmd: string,
        body: Record<string, unknown>,
        ackTimeoutMs?: number,
        explicitReqId?: string,
      ) => Promise<WsFrame>;
      waitForInboundUser: (waitMs: number) => Promise<InboundCaptureInfo | null>;
    }) => Promise<T>,
  ): Promise<T> {
    const ws = this.wsFactory(config.wsUrl);
    const pendingAcks = new Map<
      string,
      { resolve: (frame: WsFrame) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
    >();
    let inboundResolver: ((info: InboundCaptureInfo) => void) | null = null;
    let bufferedInbound: InboundCaptureInfo | null = null;
    let closed = false;

    const cleanupPending = (reason: string) => {
      for (const [reqId, item] of pendingAcks.entries()) {
        clearTimeout(item.timer);
        item.reject(new Error(reason));
        pendingAcks.delete(reqId);
      }
    };

    const closeQuietly = () => {
      if (closed) return;
      closed = true;
      try {
        ws.close(1000, "done");
      } catch {
        // ignore close errors
      }
    };

    const authReqId = generateWeComReqId("aibot_subscribe");

    const openAndAuth = new Promise<void>((resolve, reject) => {
      const connectTimer = setTimeout(() => {
        closeQuietly();
        reject(new Error("连接企业微信 AI 机器人网关超时"));
      }, Math.min(config.timeoutMs, 15000));

      let settled = false;
      const doneResolve = () => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        resolve();
      };
      const doneReject = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        reject(err);
      };

      ws.addEventListener("open", () => {
        try {
          ws.send(
            JSON.stringify({
              cmd: "aibot_subscribe",
              headers: { req_id: authReqId },
              body: {
                bot_id: config.botId,
                secret: config.secret,
              },
            }),
          );
        } catch (error) {
          doneReject(
            new Error(`发送企业微信认证帧失败：${error instanceof Error ? error.message : String(error)}`),
          );
        }
      });

      ws.addEventListener("message", (event) => {
        const raw = typeof event.data === "string" ? event.data : String(event.data ?? "");
        let frame: WsFrame;
        try {
          frame = JSON.parse(raw) as WsFrame;
        } catch {
          return;
        }
        const cmd = frame.cmd ?? "";
        const reqId = frame.headers?.req_id ?? "";

        if (!cmd && reqId === authReqId) {
          const errcode = typeof frame.errcode === "number" ? frame.errcode : -1;
          if (errcode !== 0) {
            doneReject(
              new Error(`企业微信机器人认证失败（errcode=${errcode}）：${frame.errmsg || "请检查 Bot ID / Secret"}`),
            );
            closeQuietly();
            return;
          }
          doneResolve();
          return;
        }

        const inbound = extractInboundCapture(frame);
        if (inbound) {
          if (inboundResolver) {
            const resolver = inboundResolver;
            inboundResolver = null;
            resolver(inbound);
          } else if (!bufferedInbound) {
            bufferedInbound = inbound;
          }
          return;
        }

        if (!cmd && reqId && pendingAcks.has(reqId)) {
          const pending = pendingAcks.get(reqId)!;
          clearTimeout(pending.timer);
          pendingAcks.delete(reqId);
          const errcode = typeof frame.errcode === "number" ? frame.errcode : -1;
          if (errcode !== 0) {
            if (errcode === 846607) {
              pending.reject(
                new Error(
                  "企业微信触发发送频率/互动限制（errcode=846607）：请先在企业微信中向该机器人发送“1”以刷新互动额度，或稍等 1 分钟后重试。",
                ),
              );
            } else {
              pending.reject(
                new Error(`企业微信发送失败（errcode=${errcode}）：${frame.errmsg || "未知错误"}`),
              );
            }
          } else {
            pending.resolve(frame);
          }
        }
      });

      ws.addEventListener("error", (event) => {
        const detail = extractWsErrorDetail(event);
        this.logger.warn(`WeCom WebSocket error (botId=${config.botId}): ${detail || "unknown"}`);
        const err = new Error(
          detail ? `连接企业微信 AI 机器人 WebSocket 失败：${detail}` : "连接企业微信 AI 机器人 WebSocket 失败",
        );
        doneReject(err);
        cleanupPending(err.message);
      });

      ws.addEventListener("close", (event) => {
        closed = true;
        const reason = `企业微信连接已断开（code=${event.code ?? 0}${event.reason ? `, ${event.reason}` : ""}）`;
        doneReject(new Error(reason));
        cleanupPending(reason);
      });
    });

    const sendAndWaitAck = (
      cmd: string,
      body: Record<string, unknown>,
      ackTimeoutMs = 10000,
      explicitReqId?: string,
    ): Promise<WsFrame> => {
      const reqId = explicitReqId || generateWeComReqId(cmd);
      return new Promise<WsFrame>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingAcks.delete(reqId);
          reject(new Error(`等待企业微信响应超时（${Math.round(ackTimeoutMs / 1000)}s）`));
        }, ackTimeoutMs);
        pendingAcks.set(reqId, { resolve, reject, timer });
        try {
          ws.send(
            JSON.stringify({
              cmd,
              headers: { req_id: reqId },
              body,
            }),
          );
        } catch (error) {
          clearTimeout(timer);
          pendingAcks.delete(reqId);
          reject(new Error(`发送企业微信消息帧失败：${error instanceof Error ? error.message : String(error)}`));
        }
      });
    };

    const waitForInboundUser = (waitMs: number): Promise<InboundCaptureInfo | null> => {
      if (bufferedInbound) {
        const info = bufferedInbound;
        bufferedInbound = null;
        return Promise.resolve(info);
      }
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          inboundResolver = null;
          resolve(null);
        }, waitMs);
        inboundResolver = (info) => {
          clearTimeout(timer);
          resolve(info);
        };
      });
    };

    try {
      await openAndAuth;
      return await fn({ sendAndWaitAck, waitForInboundUser });
    } finally {
      cleanupPending("企业微信连接已关闭");
      closeQuietly();
    }
  }
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function waitWithTimeout(promise: Promise<void>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    promise.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
