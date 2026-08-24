import { Injectable } from "@nestjs/common";
import { canonicalizeUrl } from "../../documents/url-normalizer";
import { WechatBrowserFetcher } from "./wechat-browser-fetcher";
import { WechatHtmlParser } from "./wechat-html-parser";
import { WechatArticle, WechatArticleFetchError, WechatParseResult } from "./wechat-article.types";

@Injectable()
export class WechatArticleFetcher {
  constructor(
    private readonly parser: WechatHtmlParser,
    private readonly browser: WechatBrowserFetcher,
  ) {}

  async fetch(inputUrl: string): Promise<WechatArticle> {
    const url = this.validateUrl(inputUrl);
    let httpResult: WechatParseResult;
    try {
      const response = await this.fetchHtml(url);
      if (response.status === 404 || response.status === 410) {
        throw new WechatArticleFetchError("not_found", "公众号文章不存在或已失效");
      }
      if (response.status === 401 || response.status === 403 || response.status === 429) {
        throw new WechatArticleFetchError("access_restricted", "微信限制了当前环境访问该文章");
      }
      if (!response.ok) {
        throw new WechatArticleFetchError(
          "network_error",
          `请求公众号文章失败（HTTP ${response.status}）`,
        );
      }
      httpResult = this.parser.parse(await this.readHtml(response), url);
      if (httpResult.status === "success" && httpResult.article) {
        return { ...httpResult.article, fetchMethod: "http" };
      }
      if (["deleted", "not_found", "access_restricted"].includes(httpResult.status)) {
        throw new WechatArticleFetchError(httpResult.status as "deleted" | "not_found" | "access_restricted", httpResult.reason ?? "文章不可访问");
      }
    } catch (error) {
      if (error instanceof WechatArticleFetchError) throw error;
      throw new WechatArticleFetchError(
        "network_error",
        error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")
          ? "请求公众号文章超时"
          : `请求公众号文章失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (process.env.WECHAT_BROWSER_FALLBACK_ENABLED === "false") {
      const status = httpResult.status === "success" ? "parse_error" : httpResult.status;
      throw new WechatArticleFetchError(status, httpResult.reason ?? "未能解析出完整文章正文");
    }
    try {
      const browserResult = this.parser.parse(await this.browser.fetch(url), url);
      if (browserResult.status === "success" && browserResult.article) {
        return { ...browserResult.article, fetchMethod: "browser" };
      }
      throw new WechatArticleFetchError(
        browserResult.status === "success" ? "parse_error" : browserResult.status,
        browserResult.reason ?? "浏览器回退后仍未能解析出完整文章正文",
      );
    } catch (error) {
      if (error instanceof WechatArticleFetchError) throw error;
      throw new WechatArticleFetchError(
        "incomplete",
        `HTTP 页面内容不完整，浏览器回退失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private validateUrl(input: string) {
    let url: URL;
    try { url = new URL(input.trim()); }
    catch { throw new WechatArticleFetchError("invalid_url", "请输入有效的公众号文章 URL"); }
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "mp.weixin.qq.com") {
      throw new WechatArticleFetchError("invalid_url", "仅支持 https://mp.weixin.qq.com/ 下的公众号文章 URL");
    }
    if (!(url.pathname === "/s" || url.pathname.startsWith("/s/"))) {
      throw new WechatArticleFetchError("invalid_url", "该链接不是有效的公众号文章 URL");
    }
    // Keep request-time parameters such as `chksm`. Some WeChat article URLs
    // return an HTTP 200 shell without title/content when that signature is
    // removed. The parser still canonicalizes the URL used for persistence.
    url.hash = "";
    return url.toString();
  }

  private async fetchHtml(url: string) {
    const timeoutMs = this.duration(process.env.WECHAT_HTTP_TIMEOUT_MS, 20_000);
    const response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "zh-CN,zh;q=0.9",
        "User-Agent": process.env.WECHAT_FETCH_USER_AGENT
          ?? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      },
    });
    if (response.url) {
      const finalUrl = new URL(response.url);
      if (finalUrl.protocol !== "https:" || finalUrl.hostname.toLowerCase() !== "mp.weixin.qq.com") {
        throw new WechatArticleFetchError("access_restricted", "文章请求被重定向到非微信页面");
      }
    }
    return response;
  }

  private async readHtml(response: Response) {
    const maximumBytes = this.duration(process.env.WECHAT_MAX_HTML_BYTES, 8 * 1024 * 1024);
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
      throw new WechatArticleFetchError("parse_error", "公众号文章页面体积超过限制");
    }
    if (!response.body) return "";
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let received = 0;
    let html = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maximumBytes) {
        await reader.cancel();
        throw new WechatArticleFetchError("parse_error", "公众号文章页面体积超过限制");
      }
      html += decoder.decode(value, { stream: true });
    }
    return html + decoder.decode();
  }

  private duration(value: string | undefined, fallback: number) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(1_000, parsed) : fallback;
  }
}
