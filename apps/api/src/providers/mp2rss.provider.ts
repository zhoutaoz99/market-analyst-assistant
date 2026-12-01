import { Injectable, Logger } from "@nestjs/common";
import { canonicalizeUrl } from "../documents/url-normalizer";
import { WechatArticleFetcher } from "../fetchers/wechat/wechat-article-fetcher";
import { DEFAULT_MP2RSS_BASE_URL, SettingsService } from "../settings/settings.service";
import {
  ContentProvider,
  ProviderCapabilities,
  ProviderDocument,
  ProviderError,
  ProviderFetchResult,
  ProviderListOptions,
  ProviderSource,
} from "./provider.types";

const SUBSCRIPTIONS_PAGE_SIZE = 50;
const MAX_SUBSCRIPTION_PAGES = 100;
const ARTICLES_MAX_PAGE_SIZE = 100;
const DEFAULT_FETCH_TIMEOUT_MS = 20_000;
const DEFAULT_FETCH_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;

interface RawMpSubscriptionItem {
  sourceType?: string;
  mpId?: number;
  mpName?: string;
  mpAvatarUrl?: string | null;
  createdAt?: number;
  mpLastArticleAt?: number | null;
}

interface RawSubscriptionsResponse {
  items?: RawMpSubscriptionItem[];
  total?: number;
  page?: number;
  pageSize?: number;
}

interface RawArticleItem {
  mpId?: number;
  articleId?: string;
  title?: string;
  summary?: string;
  coverImageUrl?: string | null;
  originalUrl?: string;
  contentMarkdown?: string | null;
  publishedAt?: number;
  updatedAt?: number;
}

interface RawArticlesResponse {
  items?: RawArticleItem[];
}

export interface Mp2RssSubscription {
  mpId: number;
  mpName: string;
  mpAvatarUrl: string | null;
  createdAt: Date | null;
  mpLastArticleAt: Date | null;
  mpLastArticleAtMs: number | null;
}

@Injectable()
export class Mp2RssProvider implements ContentProvider {
  private readonly logger = new Logger(Mp2RssProvider.name);

  constructor(
    private readonly settings: SettingsService,
    private readonly wechatFetcher: WechatArticleFetcher,
  ) {}

  capabilities(): ProviderCapabilities {
    return {
      provider: "mp2rss",
      supportsIncremental: true,
      supportsFullContent: true,
      supportsSourceSearch: false,
      supportsPush: false,
    };
  }

  async healthCheck() {
    try {
      const response = await this.request<RawSubscriptionsResponse>(
        "/open-api/subscriptions?sourceType=mp&page=1&pageSize=1",
      );
      const total = typeof response?.total === "number" ? response.total : 0;
      return {
        status: "healthy",
        message: `Mp2RSS 连接正常，当前账户已订阅 ${total} 个公众号`,
        totalSubscriptions: total,
      };
    } catch (error) {
      if (error instanceof ProviderError) {
        return {
          status: error.kind === "auth_required" ? "auth_required" : "error",
          message: error.message,
        };
      }
      return {
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async resolveSource(query: string): Promise<ProviderSource[]> {
    const subscription = await this.subscribeByArticleUrl(query);
    return [this.toProviderSource(subscription)];
  }

  async listSubscriptions(query?: string): Promise<Mp2RssSubscription[]> {
    const byMpId = new Map<number, Mp2RssSubscription>();
    let page = 1;
    let total = Number.POSITIVE_INFINITY;

    while (page <= MAX_SUBSCRIPTION_PAGES) {
      const params = new URLSearchParams({
        sourceType: "mp",
        page: String(page),
        pageSize: String(SUBSCRIPTIONS_PAGE_SIZE),
      });
      if (query?.trim()) params.set("q", query.trim());

      const response = await this.request<RawSubscriptionsResponse>(
        `/open-api/subscriptions?${params.toString()}`,
      );
      const items = Array.isArray(response?.items) ? response.items : [];
      if (typeof response?.total === "number" && Number.isFinite(response.total)) {
        total = response.total;
      }

      for (const raw of items) {
        const parsed = this.parseSubscription(raw);
        if (parsed) byMpId.set(parsed.mpId, parsed);
      }

      if (items.length < SUBSCRIPTIONS_PAGE_SIZE || page * SUBSCRIPTIONS_PAGE_SIZE >= total) {
        break;
      }
      page += 1;
    }

    return [...byMpId.values()];
  }

  async subscribeByArticleUrl(articleUrl: string): Promise<Mp2RssSubscription> {
    const validatedUrl = this.validateArticleUrl(articleUrl);
    const beforeList = await this.listSubscriptions();
    const beforeIds = new Set(beforeList.map((item) => item.mpId));

    await this.request<void>("/open-api/subscriptions", {
      method: "POST",
      body: JSON.stringify({ articleUrl: validatedUrl }),
    });

    const afterList = await this.listSubscriptions();
    const added = afterList.filter((item) => !beforeIds.has(item.mpId));
    if (added.length === 1) {
      return added[0];
    }

    const candidates = added.length > 1 ? added : afterList;
    const matched = await this.matchSubscriptionByArticleUrl(validatedUrl, candidates);
    if (matched) return matched;

    if (added.length > 1) {
      return [...added].sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0))[0];
    }

    throw new ProviderError(
      "invalid_response",
      "该公众号已在 Mp2RSS 订阅列表中，但无法从链接自动识别公众号名称，请点击「从 Mp2RSS 同步订阅」导入",
    );
  }

  async unsubscribe(providerSourceId: string | number): Promise<void> {
    const mpId = this.parseMpId(providerSourceId);
    await this.request<void>(`/open-api/subscriptions/${mpId}`, {
      method: "DELETE",
    });
  }

  async listLatest(
    providerSourceId: string,
    limit = 50,
    options: ProviderListOptions = {},
  ): Promise<ProviderFetchResult> {
    const mpId = this.parseMpId(providerSourceId);
    const pageSize = Math.max(1, Math.min(ARTICLES_MAX_PAGE_SIZE, Math.trunc(limit) || 50));
    const response = await this.request<RawArticlesResponse>(
      `/open-api/subscriptions/${mpId}/articles?page=1&pageSize=${pageSize}`,
    );
    const items = Array.isArray(response?.items) ? response.items : [];
    const documents = this.mapArticles(mpId, items);
    options.onProgress?.({ completed: documents.length, total: documents.length });
    return {
      documents,
      refreshStatus: "completed",
    };
  }

  toProviderSource(subscription: Mp2RssSubscription): ProviderSource {
    return {
      providerSourceId: String(subscription.mpId),
      name: subscription.mpName,
      avatarUrl: subscription.mpAvatarUrl ?? undefined,
      raw: {
        mp_id: subscription.mpId,
        mp_name: subscription.mpName,
        mp_avatar_url: subscription.mpAvatarUrl,
        mp_last_article_at: subscription.mpLastArticleAtMs,
      },
    };
  }

  private async matchSubscriptionByArticleUrl(
    articleUrl: string,
    candidates: Mp2RssSubscription[],
  ): Promise<Mp2RssSubscription | null> {
    if (!candidates.length) return null;
    try {
      const article = await this.wechatFetcher.fetch(articleUrl);
      const targetName = normalizeName(article.sourceName);
      if (!targetName) return null;
      return candidates.find((item) => normalizeName(item.mpName) === targetName) ?? null;
    } catch {
      return null;
    }
  }

  private mapArticles(mpId: number, items: RawArticleItem[]): ProviderDocument[] {
    const documents: ProviderDocument[] = [];
    for (const item of items) {
      const originalUrl = item.originalUrl?.trim();
      const title = item.title?.trim();
      if (!originalUrl || !title) continue;
      const canonicalUrl = canonicalizeUrl(originalUrl);
      const publishedAt = toDate(item.publishedAt);
      const updatedAt = toDate(item.updatedAt);
      const articleId = item.articleId?.trim() || canonicalUrl;
      const summary = item.summary?.trim() || "";
      const coverImageUrl = item.coverImageUrl?.trim() || null;

      documents.push({
        providerItemId: articleId,
        providerSourceId: String(mpId),
        title,
        url: canonicalUrl,
        publishedAt,
        contentHtml: "",
        contentMarkdown: typeof item.contentMarkdown === "string" ? item.contentMarkdown : "",
        metadata: {
          mp2rss_summary: summary || null,
          cover_image_url: coverImageUrl,
          mp2rss_updated_at: updatedAt?.toISOString() ?? null,
        },
        // Keep receipt payload lightweight; do not duplicate full contentMarkdown.
        raw: {
          mp_id: item.mpId ?? mpId,
          article_id: articleId,
          title,
          summary,
          cover_image_url: coverImageUrl,
          original_url: originalUrl,
          published_at: item.publishedAt ?? null,
          updated_at: item.updatedAt ?? null,
        },
      });
    }
    return documents;
  }

  private parseSubscription(raw: RawMpSubscriptionItem): Mp2RssSubscription | null {
    if (raw.sourceType && raw.sourceType !== "mp") return null;
    const mpId = Number(raw.mpId);
    const mpName = raw.mpName?.trim();
    if (!Number.isInteger(mpId) || mpId <= 0 || !mpName) return null;
    const lastArticleAtMs = typeof raw.mpLastArticleAt === "number" && Number.isFinite(raw.mpLastArticleAt)
      ? raw.mpLastArticleAt
      : null;
    return {
      mpId,
      mpName,
      mpAvatarUrl: raw.mpAvatarUrl?.trim() || null,
      createdAt: toDate(raw.createdAt) ?? null,
      mpLastArticleAt: lastArticleAtMs !== null ? toDate(lastArticleAtMs) ?? null : null,
      mpLastArticleAtMs: lastArticleAtMs,
    };
  }

  private parseMpId(value: string | number) {
    const parsed = Number(String(value).trim());
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new ProviderError("invalid_response", `无效的 Mp2RSS 公众号 ID：${value}`);
    }
    return parsed;
  }

  private validateArticleUrl(input: string) {
    let parsed: URL;
    try {
      parsed = new URL(input.trim());
    } catch {
      throw new ProviderError("invalid_response", "请输入有效的微信公众号文章 URL");
    }
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.hostname.toLowerCase() !== "mp.weixin.qq.com") {
      throw new ProviderError("invalid_response", "仅支持 https://mp.weixin.qq.com/ 下的公众号文章链接");
    }
    if (!(parsed.pathname === "/s" || parsed.pathname.startsWith("/s/"))) {
      throw new ProviderError("invalid_response", "该链接不是有效的微信公众号文章链接");
    }
    parsed.hash = "";
    return parsed.toString();
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const config = await this.settings.get("mp2rss");
    const feedKey = config.feedKey?.trim();
    if (!feedKey) {
      throw new ProviderError("auth_required", "尚未配置 Mp2RSS Feed 密钥，请先前往「设置」页完成配置");
    }
    const baseUrl = (config.baseUrl?.trim() || DEFAULT_MP2RSS_BASE_URL).replace(/\/+$/, "");
    const url = `${baseUrl}${path}`;
    const timeoutMs = parseTimeoutMs(process.env.MP2RSS_FETCH_TIMEOUT_MS, DEFAULT_FETCH_TIMEOUT_MS);
    const method = (init.method ?? "GET").toUpperCase();
    const maxRetries =
      method === "GET" || method === "HEAD"
        ? parseNonNegativeInt(process.env.MP2RSS_FETCH_MAX_RETRIES, DEFAULT_FETCH_MAX_RETRIES, 5)
        : 0;
    const retryBaseDelayMs = parseNonNegativeInt(
      process.env.MP2RSS_RETRY_BASE_DELAY_MS,
      DEFAULT_RETRY_BASE_DELAY_MS,
      10_000,
    );

    const headers: HeadersInit = {
      Accept: "application/json",
      Authorization: `Bearer ${feedKey}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    };

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      let response: Response;
      let text = "";
      try {
        response = await fetch(url, {
          ...init,
          signal: AbortSignal.timeout(timeoutMs),
          headers,
        });
        if (response.status === 204) {
          return undefined as T;
        }
        text = await response.text();
      } catch (error) {
        const providerError = buildNetworkProviderError(error, attempt);
        if (attempt < maxRetries) {
          const delayMs = computeRetryDelayMs(retryBaseDelayMs, attempt);
          this.logger.warn(
            `Mp2RSS ${method} ${path} 网络异常（第 ${attempt + 1}/${maxRetries + 1} 次尝试）：${formatNetworkCause(error) || (error instanceof Error ? error.message : String(error))}，${delayMs}ms 后自动重试`,
          );
          await sleep(delayMs);
          continue;
        }
        throw providerError;
      }

      let body: Record<string, unknown> | null = null;
      if (text) {
        try {
          body = JSON.parse(text) as Record<string, unknown>;
        } catch {
          body = null;
        }
      }

      if (!response.ok) {
        const remoteMessage = typeof body?.errorMessage === "string"
          ? body.errorMessage.trim()
          : "";
        const retryAfterSec = parseRetryAfterSec(response.headers.get("retry-after"));
        const retryableStatus = response.status === 408 || response.status >= 500;
        if (retryableStatus && attempt < maxRetries) {
          const delayMs = computeRetryDelayMs(retryBaseDelayMs, attempt);
          this.logger.warn(
            `Mp2RSS ${method} ${path} 返回 HTTP ${response.status}（第 ${attempt + 1}/${maxRetries + 1} 次尝试），${delayMs}ms 后自动重试`,
          );
          await sleep(delayMs);
          continue;
        }
        throw this.toProviderError(response.status, remoteMessage, retryAfterSec, attempt);
      }

      if (!text) return {} as T;
      if (!body) {
        throw new ProviderError("invalid_response", "Mp2RSS 返回了无法解析的响应内容", response.status);
      }
      return body as T;
    }

    throw new ProviderError("transient", "请求 Mp2RSS 失败，请稍后重试");
  }

  private toProviderError(
    status: number,
    remoteMessage: string,
    retryAfterSec?: number,
    retriesDone = 0,
  ): ProviderError {
    if (status === 401) {
      return new ProviderError(
        "auth_required",
        remoteMessage
          ? `Mp2RSS Feed 密钥无效或已重置（${remoteMessage}）`
          : "Mp2RSS Feed 密钥无效或已重置，请前往「设置」页更新",
        status,
      );
    }
    if (status === 403) {
      return new ProviderError(
        "auth_required",
        remoteMessage
          ? `Mp2RSS 会员已过期或无权限（${remoteMessage}）`
          : "Mp2RSS 会员已过期，请续费后重试",
        status,
      );
    }
    if (status === 429) {
      return new ProviderError(
        "rate_limited",
        remoteMessage
          ? `Mp2RSS 接口触发限流（${remoteMessage}）`
          : "Mp2RSS 接口触发限流，请稍后重试",
        status,
        retryAfterSec,
      );
    }
    if (status === 400) {
      if (/limit reached/i.test(remoteMessage)) {
        return new ProviderError(
          "invalid_response",
          "Mp2RSS 订阅数已达当前套餐上限，请取消部分订阅或升级套餐",
          status,
        );
      }
      return new ProviderError(
        "invalid_response",
        remoteMessage ? `Mp2RSS 请求参数无效：${remoteMessage}` : "Mp2RSS 请求参数无效",
        status,
      );
    }
    if (status === 404) {
      if (/not subscribed/i.test(remoteMessage)) {
        return new ProviderError(
          "invalid_response",
          "该公众号在 Mp2RSS 中未订阅或已取消订阅",
          status,
        );
      }
      return new ProviderError(
        "invalid_response",
        remoteMessage
          ? `无法从文章链接识别公众号（${remoteMessage}）`
          : "无法从文章链接识别公众号，请检查链接是否有效",
        status,
      );
    }
    if (status === 408 || status >= 500) {
      const retryNote = retriesDone > 0 ? `，已重试 ${retriesDone} 次` : "";
      return new ProviderError(
        "transient",
        remoteMessage
          ? `Mp2RSS 服务暂时不可用（HTTP ${status}${retryNote}：${remoteMessage}）`
          : `Mp2RSS 服务暂时不可用（HTTP ${status}${retryNote}）`,
        status,
      );
    }
    return new ProviderError(
      "invalid_response",
      remoteMessage || `Mp2RSS 请求失败（HTTP ${status}）`,
      status,
    );
  }
}

function buildNetworkProviderError(error: unknown, retriesDone: number): ProviderError {
  const isTimeout = error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
  const retryNote = retriesDone > 0 ? `（已重试 ${retriesDone} 次）` : "";
  if (isTimeout) {
    return new ProviderError("transient", `请求 Mp2RSS 超时${retryNote}，请稍后重试`);
  }
  const baseMessage = error instanceof Error ? error.message : String(error);
  const causeDetail = formatNetworkCause(error);
  const fullDetail = causeDetail && !baseMessage.includes(causeDetail)
    ? `${baseMessage} (${causeDetail})`
    : baseMessage;
  return new ProviderError("transient", `请求 Mp2RSS 失败${retryNote}：${fullDetail}`);
}

function formatNetworkCause(error: unknown): string {
  const parts: string[] = [];
  let cursor: unknown = error;
  for (let depth = 0; depth < 4 && cursor && typeof cursor === "object"; depth += 1) {
    const obj = cursor as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown[] };
    if (depth > 0) {
      if (typeof obj.code === "string" && obj.code.trim()) {
        parts.push(obj.code.trim());
      } else if (typeof obj.message === "string" && obj.message.trim()) {
        parts.push(obj.message.trim());
      }
    }
    if (Array.isArray(obj.errors) && obj.errors.length > 0 && !obj.cause) {
      cursor = obj.errors[0];
    } else {
      cursor = obj.cause;
    }
  }
  return Array.from(new Set(parts)).join(": ");
}

function parseNonNegativeInt(value: string | undefined, fallback: number, max: number) {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(max, Math.trunc(parsed));
}

function computeRetryDelayMs(baseDelayMs: number, attempt: number): number {
  if (baseDelayMs <= 0) return 0;
  const jitterFactor = 0.85 + Math.random() * 0.3;
  return Math.round(baseDelayMs * 2 ** attempt * jitterFactor);
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseTimeoutMs(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 1000 ? parsed : fallback;
}

function parseRetryAfterSec(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) return undefined;
  const deltaSec = Math.ceil((timestamp - Date.now()) / 1000);
  return deltaSec > 0 ? deltaSec : undefined;
}

function toDate(value: unknown): Date | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  const date = new Date(value < 10_000_000_000 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function normalizeName(value: string) {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("zh-CN");
}
