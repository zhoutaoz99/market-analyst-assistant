import { Injectable } from "@nestjs/common";
import * as cheerio from "cheerio";
import { canonicalizeUrl } from "../documents/url-normalizer";
import { WechatArticleFetcher } from "../fetchers/wechat/wechat-article-fetcher";
import { WechatArticleFetchError } from "../fetchers/wechat/wechat-article.types";
import {
  ContentProvider,
  ProviderCapabilities,
  ProviderDocument,
  ProviderError,
  ProviderFetchProgress,
  ProviderFetchResult,
  ProviderHistoryOptions,
  ProviderListOptions,
  ProviderSource,
} from "./provider.types";

interface FeedLink {
  id: string;
  url: string;
  feedTitle?: string;
  feedPublishedAt?: Date;
  feedSourceIdentifier?: string;
}

/**
 * A deliberately small RSS adapter: the feed is discovery-only.  Article body,
 * title, author and canonical URL always come from the existing WeChat parser.
 */
@Injectable()
export class RssProvider implements ContentProvider {
  constructor(private readonly articles: WechatArticleFetcher) {}

  capabilities(): ProviderCapabilities {
    return {
      provider: "rss",
      supportsIncremental: true,
      supportsBackfill: true,
      supportsFullContent: false,
      supportsSourceSearch: false,
      supportsPush: false,
    };
  }

  async healthCheck() {
    return { status: "healthy", message: "RSS 订阅源按来源 URL 独立检查" };
  }

  async resolveSource(query: string): Promise<ProviderSource[]> {
    const url = this.validateFeedUrl(query);
    const feed = await this.fetchFeed(url);
    return [{
      providerSourceId: url,
      name: feed.title || new URL(url).hostname,
      description: feed.description,
      raw: { feedUrl: url },
    }];
  }

  async listLatest(
    providerSourceId: string,
    limit = 30,
    options: ProviderListOptions = {},
  ): Promise<ProviderFetchResult> {
    const feedUrl = this.validateFeedUrl(providerSourceId);
    const feed = await this.fetchFeed(feedUrl);
    const links = feed.links.slice(0, Math.max(1, limit));
    options.onProgress?.({ completed: 0, total: links.length });
    const fetched = await this.fetchArticles(feedUrl, links, options.onProgress);
    return { ...fetched, refreshStatus: "completed" };
  }

  async listHistory(
    providerSourceId: string,
    since: Date,
    maxPages: number,
    _options: ProviderHistoryOptions = {},
  ): Promise<ProviderFetchResult> {
    const feedUrl = this.validateFeedUrl(providerSourceId);
    const feed = await this.fetchFeed(feedUrl);
    const limit = Math.max(1, maxPages) * 100;
    const links = feed.links
      .filter((item) => !item.feedPublishedAt || item.feedPublishedAt >= since)
      .slice(0, limit);
    const fetched = await this.fetchArticles(feedUrl, links);
    return { ...fetched, refreshStatus: "completed" };
  }

  private async fetchArticles(
    feedUrl: string,
    links: FeedLink[],
    onProgress?: (progress: ProviderFetchProgress) => void,
  ): Promise<{ documents: ProviderDocument[]; message?: string }> {
    const documents: Array<ProviderDocument | undefined> = new Array(links.length);
    const failures = new Map<string, number>();
    const concurrency = Math.max(1, Math.min(8, Number(process.env.RSS_ARTICLE_CONCURRENCY ?? 3) || 3));
    let next = 0;
    let completed = 0;
    const worker = async () => {
      while (next < links.length) {
        const index = next++;
        const link = links[index];
        try {
          const article = await this.articles.fetch(link.url);
          documents[index] = {
            providerItemId: link.id || article.canonicalUrl,
            providerSourceId: feedUrl,
            sourceIdentifier: link.feedSourceIdentifier,
            sourceName: link.feedSourceIdentifier,
            title: article.title,
            author: article.author || article.sourceName,
            url: article.canonicalUrl,
            publishedAt: article.publishedAt ?? link.feedPublishedAt,
            contentHtml: article.contentHtml,
            contentMarkdown: article.contentMarkdown,
            raw: {
              feed_item_id: link.id,
              feed_title: link.feedTitle,
              original_url: link.url,
              fetch_method: article.fetchMethod,
              // Aggregate feeds use item/author as the public-account ID.
              source_identifier: link.feedSourceIdentifier ?? null,
            },
          };
        } catch (error) {
          // A single deleted or temporarily restricted article must not block the feed.
          if (!(error instanceof WechatArticleFetchError)) throw error;
          failures.set(error.kind, (failures.get(error.kind) ?? 0) + 1);
        } finally {
          completed += 1;
          onProgress?.({ completed, total: links.length });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, links.length) }, worker));
    const successful = documents.filter((item): item is ProviderDocument => Boolean(item));
    const failureCount = [...failures.values()].reduce((total, count) => total + count, 0);
    const failureSummary = [...failures.entries()]
      .map(([kind, count]) => `${kind}: ${count}`)
      .join("，");
    if (links.length && !successful.length) {
      throw new ProviderError(
        "no_content",
        `RSS 中 ${links.length} 篇候选文章均抓取失败${failureSummary ? `（${failureSummary}）` : ""}`,
      );
    }
    return {
      documents: successful,
      ...(failureCount ? {
        message: `${failureCount} 篇候选文章抓取失败${failureSummary ? `（${failureSummary}）` : ""}`,
      } : {}),
    };
  }

  private async fetchFeed(url: string) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Number(process.env.RSS_FETCH_TIMEOUT_MS ?? 20_000));
    try {
      const response = await fetch(url, {
        redirect: "follow",
        signal: controller.signal,
        headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" },
      });
      if (!response.ok) throw new ProviderError("transient", `RSS HTTP ${response.status}`, response.status);
      const xml = await response.text();
      const maximumBytes = Number(process.env.RSS_MAX_BYTES ?? 5 * 1024 * 1024);
      if (Buffer.byteLength(xml) > maximumBytes) throw new ProviderError("invalid_response", "RSS 内容超过大小限制");
      const $ = cheerio.load(xml, { xml: true });
      const channel = $("channel").first();
      const title = channel.children("title").first().text().trim() || $("feed > title").first().text().trim();
      const description = channel.children("description").first().text().trim() || $("feed > subtitle").first().text().trim();
      const nodes = $("item").toArray();
      const seen = new Set<string>();
      const links: FeedLink[] = [];
      for (const node of nodes) {
        const item = $(node);
        const feedSourceIdentifier = item.children("author").first().text().trim();
        if (!feedSourceIdentifier) continue;
        const rawLink = item.children("link").first().attr("href") || item.children("link").first().text().trim();
        const guid = item.children("guid, id").first().text().trim();
        const candidate = rawLink || (/^https?:\/\//i.test(guid) ? guid : "");
        if (!candidate) continue;
        let articleUrl: string;
        try { articleUrl = new URL(candidate, url).toString(); }
        catch { continue; }
        if (new URL(articleUrl).hostname.toLowerCase() !== "mp.weixin.qq.com") continue;
        const dedupeUrl = canonicalizeUrl(articleUrl);
        if (seen.has(dedupeUrl)) continue;
        seen.add(dedupeUrl);
        const dateText = item.children("pubDate, published, updated").first().text().trim();
        const date = dateText ? new Date(dateText) : undefined;
        links.push({
          id: guid || articleUrl,
          url: articleUrl,
          feedTitle: item.children("title").first().text().trim() || undefined,
          feedPublishedAt: date && !Number.isNaN(date.getTime()) ? date : undefined,
          feedSourceIdentifier,
        });
      }
      if (!nodes.length) throw new ProviderError("invalid_response", "未找到 RSS item");
      if (!nodes.every((node) => Boolean($(node).children("author").first().text().trim()))) {
        throw new ProviderError("invalid_response", "聚合 RSS 的每个 item 都必须包含 author");
      }
      if (!links.length) {
        throw new ProviderError("invalid_response", "聚合 RSS 中未找到有效的微信公众号文章链接");
      }
      return { title, description, links };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("transient", error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timeout);
    }
  }

  private validateFeedUrl(value: string) {
    let url: URL;
    try { url = new URL(value.trim()); }
    catch { throw new ProviderError("invalid_response", "请输入有效的 RSS URL"); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new ProviderError("invalid_response", "RSS URL 仅支持 HTTP/HTTPS");
    return url.toString();
  }
}
