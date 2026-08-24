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
    _options: ProviderListOptions = {},
  ): Promise<ProviderFetchResult> {
    const feedUrl = this.validateFeedUrl(providerSourceId);
    const feed = await this.fetchFeed(feedUrl);
    return { documents: await this.fetchArticles(feedUrl, feed.links.slice(0, Math.max(1, limit))), refreshStatus: "completed" };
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
    return { documents: await this.fetchArticles(feedUrl, links), refreshStatus: "completed" };
  }

  private async fetchArticles(feedUrl: string, links: FeedLink[]): Promise<ProviderDocument[]> {
    const documents: Array<ProviderDocument | undefined> = new Array(links.length);
    const concurrency = Math.max(1, Math.min(8, Number(process.env.RSS_ARTICLE_CONCURRENCY ?? 3) || 3));
    let next = 0;
    const worker = async () => {
      while (next < links.length) {
        const index = next++;
        const link = links[index];
        try {
          const article = await this.articles.fetch(link.url);
          documents[index] = {
            providerItemId: link.id || article.canonicalUrl,
            providerSourceId: feedUrl,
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
              source_identifier: article.sourceIdentifier ?? null,
            },
          };
        } catch (error) {
          // A single deleted or temporarily restricted article must not block the feed.
          if (!(error instanceof WechatArticleFetchError)) throw error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, links.length) }, worker));
    return documents.filter((item): item is ProviderDocument => Boolean(item));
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
      const nodes = $("item, entry").toArray();
      const seen = new Set<string>();
      const links: FeedLink[] = [];
      for (const node of nodes) {
        const item = $(node);
        const rawLink = item.children("link").first().attr("href") || item.children("link").first().text().trim();
        const guid = item.children("guid, id").first().text().trim();
        const candidate = rawLink || (/^https?:\/\//i.test(guid) ? guid : "");
        if (!candidate) continue;
        let articleUrl: string;
        try { articleUrl = canonicalizeUrl(new URL(candidate, url).toString()); }
        catch { continue; }
        if (new URL(articleUrl).hostname.toLowerCase() !== "mp.weixin.qq.com") continue;
        if (seen.has(articleUrl)) continue;
        seen.add(articleUrl);
        const dateText = item.children("pubDate, published, updated").first().text().trim();
        const date = dateText ? new Date(dateText) : undefined;
        links.push({
          id: guid || articleUrl,
          url: articleUrl,
          feedTitle: item.children("title").first().text().trim() || undefined,
          feedPublishedAt: date && !Number.isNaN(date.getTime()) ? date : undefined,
        });
      }
      if (!nodes.length) throw new ProviderError("invalid_response", "未找到 RSS item 或 Atom entry");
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
