import { WechatArticleFetcher } from "../src/fetchers/wechat/wechat-article-fetcher";
import { WechatArticleFetchError } from "../src/fetchers/wechat/wechat-article.types";
import { WechatBrowserFetcher } from "../src/fetchers/wechat/wechat-browser-fetcher";
import { WechatHtmlParser } from "../src/fetchers/wechat/wechat-html-parser";

const completeHtml = `
  <h1 id="activity-name">可直接抓取的文章</h1>
  <a id="js_name">测试公众号</a>
  <div id="js_content">
    <p>这是一篇可以通过普通 HTTP 请求直接获取的文章，正文长度已经超过完整性校验所要求的最小字符数量。</p>
    <p>第二段用于补充更多正文，以覆盖直接抓取成功的测试路径。</p>
  </div>
`;

describe("WechatArticleFetcher", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.WECHAT_BROWSER_FALLBACK_ENABLED;
  });

  it("uses HTTP first and skips the browser when parsing succeeds", async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(completeHtml, {
      status: 200,
      headers: { "Content-Type": "text/html" },
    })) as typeof fetch;
    const browser = { fetch: jest.fn() } as unknown as WechatBrowserFetcher;
    const fetcher = new WechatArticleFetcher(new WechatHtmlParser(), browser);

    await expect(fetcher.fetch("https://mp.weixin.qq.com/s/Http_1?scene=1")).resolves.toMatchObject({
      title: "可直接抓取的文章",
      fetchMethod: "http",
      canonicalUrl: "https://mp.weixin.qq.com/s/Http_1",
    });
    expect(browser.fetch).not.toHaveBeenCalled();
  });

  it("keeps chksm while requesting an article and removes it from the stored URL", async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(completeHtml, {
      status: 200,
      headers: { "Content-Type": "text/html" },
    })) as typeof fetch;
    const browser = { fetch: jest.fn() } as unknown as WechatBrowserFetcher;
    const fetcher = new WechatArticleFetcher(new WechatHtmlParser(), browser);
    const url = "https://mp.weixin.qq.com/s?__biz=abc&mid=12&idx=1&sn=xyz&chksm=signed";

    await expect(fetcher.fetch(url)).resolves.toMatchObject({
      canonicalUrl: "https://mp.weixin.qq.com/s?__biz=abc&idx=1&mid=12&sn=xyz",
    });
    expect(global.fetch).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ redirect: "follow" }),
    );
  });

  it("uses the browser fallback only for an incomplete HTTP page", async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response("<html><body>loading</body></html>")) as typeof fetch;
    const browser = { fetch: jest.fn().mockResolvedValue(completeHtml) } as unknown as WechatBrowserFetcher;
    const fetcher = new WechatArticleFetcher(new WechatHtmlParser(), browser);

    await expect(fetcher.fetch("https://mp.weixin.qq.com/s/Browser_1")).resolves.toMatchObject({
      fetchMethod: "browser",
    });
    expect(browser.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not use the browser to bypass an access restriction page", async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response("<h2>当前环境异常</h2>")) as typeof fetch;
    const browser = { fetch: jest.fn() } as unknown as WechatBrowserFetcher;
    const fetcher = new WechatArticleFetcher(new WechatHtmlParser(), browser);

    await expect(fetcher.fetch("https://mp.weixin.qq.com/s/Restricted_1"))
      .rejects.toMatchObject<Partial<WechatArticleFetchError>>({ kind: "access_restricted" });
    expect(browser.fetch).not.toHaveBeenCalled();
  });

  it("rejects non-WeChat URLs before making a request", async () => {
    global.fetch = jest.fn() as typeof fetch;
    const browser = { fetch: jest.fn() } as unknown as WechatBrowserFetcher;
    const fetcher = new WechatArticleFetcher(new WechatHtmlParser(), browser);

    await expect(fetcher.fetch("https://example.com/s/article"))
      .rejects.toMatchObject<Partial<WechatArticleFetchError>>({ kind: "invalid_url" });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
