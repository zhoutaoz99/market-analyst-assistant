import { Injectable } from "@nestjs/common";
import { htmlToMarkdownWithoutImages, stripMarkdownImages } from "../documents/content-formats";
import { SettingsService } from "../settings/settings.service";
import {
  ContentProvider,
  ProviderCapabilities,
  ProviderDocument,
  ProviderError,
  ProviderFetchResult,
  ProviderHistoryOptions,
  ProviderListOptions,
  ProviderSource,
} from "./provider.types";

type JsonObject = Record<string, unknown>;

export interface WeRssSourceRegistration {
  providerSourceId: string;
  name: string;
  description?: string;
  avatarUrl?: string;
}

@Injectable()
export class WeRssProvider implements ContentProvider {
  constructor(private readonly settings: SettingsService) {}

  capabilities(): ProviderCapabilities {
    return {
      provider: "werss",
      supportsIncremental: true,
      supportsBackfill: true,
      supportsFullContent: true,
      supportsSourceSearch: true,
      supportsPush: false,
    };
  }

  async healthCheck() {
    try {
      await this.request("/mps?offset=0&limit=1");
      return { status: "healthy", message: "WeRSS API 与访问密钥可用；微信采集限流状态以各来源同步结果为准" };
    } catch (error) {
      if (error instanceof ProviderError) {
        return { status: error.kind, message: error.message };
      }
      return { status: "unavailable", message: String(error) };
    }
  }

  async resolveSource(query: string): Promise<ProviderSource[]> {
    const response = await this.request(`/mps/search/${encodeURIComponent(query)}`);
    return this.collection(response).map((item) => ({
      providerSourceId: this.string(item.id ?? item.mp_id ?? item.fakeid ?? item.faker_id),
      name: this.string(item.mp_name ?? item.name ?? item.nickname) || "未命名公众号",
      description: this.string(item.mp_intro ?? item.description ?? item.signature),
      avatarUrl: this.string(item.mp_cover ?? item.avatar ?? item.head_img ?? item.round_head_img),
      raw: item,
    })).filter((item) => Boolean(item.providerSourceId));
  }

  async registerSource(source: WeRssSourceRegistration): Promise<string> {
    const providerSourceId = source.providerSourceId.trim();
    if (providerSourceId.startsWith("MP_WXS_")) return providerSourceId;

    const response = this.object(await this.request("/mps", {
      method: "POST",
      body: {
        mp_id: providerSourceId,
        mp_name: source.name.trim(),
        mp_intro: source.description?.trim() || undefined,
        avatar: source.avatarUrl?.trim() || undefined,
      },
    }));
    const registeredId = this.string(response.id ?? response.mp_id);
    if (!registeredId) {
      throw new ProviderError("invalid_response", "WeRSS 添加公众号后未返回订阅 ID");
    }
    return registeredId;
  }

  async unregisterSource(providerSourceId: string): Promise<void> {
    await this.request(`/mps/${encodeURIComponent(providerSourceId.trim())}`, { method: "DELETE" });
  }

  async listLatest(
    providerSourceId: string,
    limit = 30,
    options: ProviderListOptions = {},
  ): Promise<ProviderFetchResult> {
    const refresh = options.refresh ?? true;
    let refreshStatus: ProviderFetchResult["refreshStatus"] = "completed";
    let refreshMessage: string | undefined;
    let refreshDiagnostics: string | undefined;
    if (refresh) {
      try {
        const refreshResponse = await this.request(`/mps/update/${encodeURIComponent(providerSourceId)}`);
        refreshDiagnostics = this.describeRefreshResponse(refreshResponse);
      } catch (error) {
        if (!(error instanceof ProviderError) || error.kind !== "rate_limited") throw error;
        refreshStatus = "rate_limited";
        refreshMessage = error.message;
      }
    }

    let summaries = await this.listArticleSummaries(providerSourceId, limit);
    const requireContent = options.requireContent ?? false;
    const waitForContentMs = this.duration(
      options.waitForContentMs ?? Number(process.env.WERSS_SYNC_WAIT_MS ?? 240000),
      240000,
      0,
    );
    const pollIntervalMs = this.duration(
      options.pollIntervalMs ?? Number(process.env.WERSS_SYNC_POLL_MS ?? 5000),
      5000,
      250,
    );
    const deadline = Date.now() + waitForContentMs;
    while (requireContent && !summaries.length && Date.now() < deadline) {
      await this.delay(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
      summaries = await this.listArticleSummaries(providerSourceId, limit);
    }

    if (requireContent && !summaries.length) {
      const waitedSeconds = Math.ceil(waitForContentMs / 1000);
      if (refreshStatus === "rate_limited") {
        const detail = refreshMessage ? ` WeRSS 返回：${refreshMessage}。` : "";
        throw new ProviderError(
          "rate_limited",
          `WeRSS 明确限制了本次更新，等待 ${waitedSeconds} 秒后缓存仍无文章。${detail}`
          + "已进入限流冷却。",
        );
      }
      const diagnostics = refreshDiagnostics ? ` ${refreshDiagnostics}。` : "";
      const operation = refresh ? "WeRSS 更新请求已完成" : "WeRSS 首次采集等待已结束";
      throw new ProviderError(
        "no_content",
        `${operation}，但等待 ${waitedSeconds} 秒后缓存仍无文章。${diagnostics}`
        + "未收到明确限流信号，请检查 WeRSS 授权、采集模式和任务日志。",
      );
    }

    const documents = await this.mapDocuments(providerSourceId, summaries);
    return {
      documents,
      refreshStatus,
      message: refreshMessage,
    };
  }

  async listHistory(
    providerSourceId: string,
    since: Date,
    maxPages: number,
    options: ProviderHistoryOptions = {},
  ): Promise<ProviderFetchResult> {
    const initialMarker = await this.getSourceSyncMarker(providerSourceId);
    let refreshStatus: ProviderFetchResult["refreshStatus"] = "completed";
    let refreshMessage: string | undefined;
    const pageCount = Math.max(1, Math.min(10, Math.floor(maxPages)));

    try {
      await this.request(
        `/mps/update/${encodeURIComponent(providerSourceId)}?start_page=0&end_page=${pageCount}`,
      );
    } catch (error) {
      if (!(error instanceof ProviderError) || error.kind !== "rate_limited") throw error;
      refreshStatus = "rate_limited";
      refreshMessage = error.message;
    }

    const summaries = refreshStatus === "completed"
      ? await this.waitForHistoryCollection(providerSourceId, since, pageCount, initialMarker, options)
      : await this.listArticleSummariesSince(providerSourceId, since);
    const documents = await this.mapDocuments(providerSourceId, summaries);
    return {
      documents,
      refreshStatus,
      message: refreshMessage,
    };
  }

  private async mapDocuments(providerSourceId: string, summaries: JsonObject[]) {
    const documents: ProviderDocument[] = [];
    for (const summary of summaries) {
      const itemId = this.string(summary.id ?? summary.article_id ?? summary.appmsgid ?? summary.url);
      let full = summary;
      if (itemId && !summary.content && !summary.content_html && !summary.content_text) {
        try {
          full = this.object(await this.request(`/articles/${encodeURIComponent(itemId)}`));
        } catch {
          // A title-only document is still useful and can be versioned when content arrives later.
        }
      }
      const merged = { ...summary, ...full };
      const html = this.string(merged.content_html ?? merged.content ?? merged.description);
      documents.push({
        providerItemId: itemId,
        providerSourceId,
        title: this.string(merged.title) || "无标题文章",
        author: this.string(merged.author ?? merged.mp_name),
        url: this.string(merged.url ?? merged.link ?? merged.canonical_url),
        publishedAt: this.date(merged.publish_time ?? merged.published_at ?? merged.create_time),
        contentHtml: html,
        contentMarkdown: stripMarkdownImages(this.string(merged.content_markdown))
          || htmlToMarkdownWithoutImages(html),
        raw: merged,
      });
    }
    return documents.filter((document) => Boolean(document.url));
  }

  private async listArticleSummaries(providerSourceId: string, limit: number, offset = 0) {
    const response = await this.request(
      `/articles?offset=${offset}&limit=${Math.min(limit, 100)}&mp_id=${encodeURIComponent(providerSourceId)}`,
    );
    return this.collection(response);
  }

  private async listArticleSummariesSince(providerSourceId: string, since: Date) {
    const summaries: JsonObject[] = [];
    const pageSize = 100;
    const maxDocuments = 500;
    for (let offset = 0; offset < maxDocuments; offset += pageSize) {
      const page = await this.listArticleSummaries(providerSourceId, pageSize, offset);
      summaries.push(...page);
      const reachedCutoff = page.some((item) => {
        const publishedAt = this.date(item.publish_time ?? item.published_at ?? item.create_time);
        return publishedAt ? publishedAt < since : false;
      });
      if (page.length < pageSize || reachedCutoff) break;
    }
    return summaries.filter((item) => {
      const publishedAt = this.date(item.publish_time ?? item.published_at ?? item.create_time);
      return Boolean(publishedAt && publishedAt >= since);
    });
  }

  private async getSourceSyncMarker(providerSourceId: string) {
    const source = this.object(await this.request(`/mps/${encodeURIComponent(providerSourceId)}`));
    const marker = `${this.string(source.sync_time)}|${this.string(source.updated_at)}`;
    if (marker === "|") {
      throw new ProviderError("invalid_response", "WeRSS 未返回公众号同步状态");
    }
    return marker;
  }

  private describeRefreshResponse(value: unknown) {
    const response = this.object(value);
    const source = this.object(response.mps);
    const parts: string[] = [];
    if (response.total !== undefined) parts.push(`total=${this.string(response.total)}`);
    if (Array.isArray(response.list)) parts.push(`list=${response.list.length}`);
    if (response.time_span !== undefined) parts.push(`time_span=${this.string(response.time_span)}`);
    const syncTime = this.string(source.sync_time ?? response.sync_time);
    if (syncTime) parts.push(`sync_time=${syncTime}`);
    const updatedAt = this.string(source.updated_at ?? source.update_time ?? response.updated_at);
    if (updatedAt) parts.push(`updated_at=${updatedAt}`);
    return parts.length ? `WeRSS 响应诊断：${parts.join(", ")}` : undefined;
  }

  private async waitForHistoryCollection(
    providerSourceId: string,
    since: Date,
    pageCount: number,
    initialMarker: string,
    options: ProviderHistoryOptions,
  ) {
    const waitForCompletionMs = this.duration(
      options.waitForCompletionMs ?? Number(process.env.WERSS_HISTORY_SYNC_WAIT_MS ?? 1800000),
      1800000,
      options.waitForCompletionMs === undefined ? 1000 : 1,
    );
    const pollIntervalMs = this.duration(
      options.pollIntervalMs ?? Number(process.env.WERSS_SYNC_POLL_MS ?? 5000),
      5000,
      options.pollIntervalMs === undefined ? 250 : 1,
    );
    const settleMs = this.duration(
      options.settleMs ?? Number(process.env.WERSS_HISTORY_SETTLE_MS ?? 30000),
      30000,
      options.settleMs === undefined ? 5000 : 1,
    );
    const minimumWaitMs = this.duration(
      options.minimumWaitMs ?? pageCount * 20000,
      pageCount * 20000,
      options.minimumWaitMs === undefined ? 1000 : 1,
    );
    const startedAt = Date.now();
    const deadline = Date.now() + waitForCompletionMs;
    let providerStarted = false;
    let lastFingerprint: string | undefined;
    let lastActivityAt = startedAt;
    let latestSummaries: JsonObject[] = [];
    while (Date.now() < deadline) {
      await this.delay(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
      const marker = await this.getSourceSyncMarker(providerSourceId);
      if (!providerStarted && marker !== initialMarker) {
        providerStarted = true;
        lastActivityAt = Date.now();
      }
      const summaries = await this.listArticleSummariesSince(providerSourceId, since);
      const fingerprint = summaries
        .map((item) => {
          const id = this.string(item.id ?? item.article_id ?? item.appmsgid ?? item.url);
          const updatedAt = this.string(item.updated_at ?? item.update_time);
          const contentLength = this.string(item.content ?? item.content_html ?? item.content_text).length;
          return `${id}:${updatedAt}:${contentLength}`;
        })
        .join("|");
      if (fingerprint !== lastFingerprint) {
        latestSummaries = summaries;
        lastFingerprint = fingerprint;
        lastActivityAt = Date.now();
      }
      const now = Date.now();
      if (providerStarted && now - startedAt >= minimumWaitMs && now - lastActivityAt >= settleMs) {
        return latestSummaries;
      }
    }
    throw new ProviderError("transient", "等待 WeRSS 历史采集完成超时，请稍后重试");
  }

  private async request(
    path: string,
    options: { method?: "GET" | "POST" | "DELETE"; body?: JsonObject } = {},
  ): Promise<unknown> {
    const config = await this.settings.get("werss");
    const base = config.baseUrl.replace(/\/$/, "");
    const prefix = `/${config.apiBasePath.replace(/^\/+|\/+$/g, "")}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.requestTimeoutMs);
    try {
      if (!config.accessKey || !config.secretKey) {
        throw new ProviderError(
          "auth_required",
          "尚未配置 WeRSS API 凭据。请先在 WeRSS 的 Access Key 管理中创建 AK/SK，再到本系统“系统配置 → WeRSS 数据源”填写并保存。",
          401,
        );
      }
      const headers: Record<string, string> = { Accept: "application/json" };
      if (options.body) headers["Content-Type"] = "application/json";
      headers.Authorization = `AK-SK ${config.accessKey}:${config.secretKey}`;
      const response = await fetch(`${base}${prefix}${path}`, {
        method: options.method ?? "GET",
        body: options.body ? JSON.stringify(options.body) : undefined,
        headers,
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        const message = `WeRSS HTTP ${response.status}: ${text.slice(0, 240)}`;
        if (response.status === 401 || response.status === 403) {
          throw new ProviderError(
            "auth_required",
            "WeRSS 拒绝了 API 凭据。请确认本系统中填写的 Access Key 和 Secret Key 来自同一组且仍然有效；扫码授权成功不能替代 AK/SK 配置。",
            response.status,
          );
        }
        if (response.status === 429) throw new ProviderError("rate_limited", message, response.status);
        if (response.status >= 500) throw new ProviderError("transient", message, response.status);
        throw new ProviderError("invalid_response", message, response.status);
      }
      const body = text ? JSON.parse(text) : {};
      const record = this.object(body);
      const envelope = this.isObject(record.detail) ? record.detail : record;
      if (envelope.code !== undefined && Number(envelope.code) !== 0 && Number(envelope.code) !== 200) {
        const message = this.string(envelope.message ?? envelope.msg) || "WeRSS 返回业务错误";
        const lower = message.toLowerCase();
        if (/auth|session|login|登录|授权/.test(lower)) throw new ProviderError("auth_required", message);
        if (/频率|频繁|限流|风控|rate|risk|环境异常/.test(lower)) {
          throw new ProviderError("rate_limited", message);
        }
        throw new ProviderError("invalid_response", message);
      }
      return envelope.data ?? body;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (error instanceof SyntaxError) throw new ProviderError("invalid_response", "WeRSS 返回了非 JSON 内容");
      throw new ProviderError("transient", error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timeout);
    }
  }

  private collection(value: unknown): JsonObject[] {
    if (Array.isArray(value)) return value.filter(this.isObject);
    const object = this.object(value);
    for (const key of ["items", "list", "records", "rows", "mps", "articles"]) {
      if (Array.isArray(object[key])) return (object[key] as unknown[]).filter(this.isObject);
    }
    return [];
  }

  private object(value: unknown): JsonObject {
    return this.isObject(value) ? value : {};
  }

  private readonly isObject = (value: unknown): value is JsonObject =>
    typeof value === "object" && value !== null && !Array.isArray(value);

  private string(value: unknown) {
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  }

  private date(value: unknown): Date | undefined {
    if (!value) return undefined;
    const numeric = Number(value);
    const date = Number.isFinite(numeric)
      ? new Date(numeric < 10_000_000_000 ? numeric * 1000 : numeric)
      : new Date(String(value));
    return Number.isNaN(date.getTime()) ? undefined : date;
  }

  private delay(milliseconds: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
  }

  private duration(value: number, fallback: number, minimum: number) {
    return Number.isFinite(value) ? Math.max(minimum, value) : fallback;
  }

}
