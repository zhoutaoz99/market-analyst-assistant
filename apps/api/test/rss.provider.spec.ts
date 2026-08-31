import { WechatArticleFetcher } from "../src/fetchers/wechat/wechat-article-fetcher";
import { WechatArticleFetchError } from "../src/fetchers/wechat/wechat-article.types";
import { RssProvider } from "../src/providers/rss.provider";

describe("RssProvider", () => {
  afterEach(() => jest.restoreAllMocks());

  it("uses only original WeChat links and delegates all article parsing", async () => {
    const rssBody = `<?xml version="1.0"?>
      <rss><channel><title>测试公众号</title>
        <item>
          <title>RSS 标题不作为正文解析结果</title>
          <author>account-one</author>
          <link>https://mp.weixin.qq.com/s/article-one?chksm=signed&amp;utm_source=rss</link>
          <guid>feed-guid-one</guid>
          <description><![CDATA[<p>这段 RSS 全文必须被忽略</p>]]></description>
          <content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[RSS FULL CONTENT]]></content:encoded>
        </item>
        <item><author>account-two</author><link>https://example.com/not-wechat</link></item>
      </channel></rss>`;
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(rssBody, { status: 200 }));
    const articleFetcher = {
      fetch: jest.fn().mockResolvedValue({
        title: "微信原文标题",
        author: "原作者",
        sourceName: "测试公众号",
        sourceIdentifier: "gh_test",
        canonicalUrl: "https://mp.weixin.qq.com/s/article-one",
        publishedAt: new Date("2026-08-20T01:00:00Z"),
        contentHtml: "<p>微信原文正文</p>",
        contentMarkdown: "微信原文正文",
        fetchMethod: "http",
      }),
    } as unknown as WechatArticleFetcher;
    const provider = new RssProvider(articleFetcher);
    const onProgress = jest.fn();

    const result = await provider.listLatest("https://rss.example.test/feed.xml", 10, { onProgress });

    expect(articleFetcher.fetch).toHaveBeenCalledTimes(1);
    expect(articleFetcher.fetch).toHaveBeenCalledWith(
      "https://mp.weixin.qq.com/s/article-one?chksm=signed&utm_source=rss",
    );
    expect(result.documents).toEqual([
      expect.objectContaining({
        title: "微信原文标题",
        contentHtml: "<p>微信原文正文</p>",
        contentMarkdown: "微信原文正文",
        url: "https://mp.weixin.qq.com/s/article-one",
      }),
    ]);
    expect(JSON.stringify(result.documents)).not.toContain("RSS FULL CONTENT");
    expect(JSON.stringify(result.documents)).not.toContain("这段 RSS 全文必须被忽略");
    expect(onProgress.mock.calls.map(([progress]) => progress)).toEqual([
      { completed: 0, total: 1 },
      { completed: 1, total: 1 },
    ]);
  });

  it("rejects feeds that are not aggregate RSS items with author", async () => {
    const rss = `<?xml version="1.0"?>
      <rss><channel><title>普通 RSS</title>
        <item><link>https://mp.weixin.qq.com/s/same</link></item>
      </channel></rss>`;
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(rss, { status: 200 }));
    const articleFetcher = { fetch: jest.fn() } as unknown as WechatArticleFetcher;

    await expect(new RssProvider(articleFetcher).listLatest("https://rss.example.test/feed", 10))
      .rejects.toMatchObject({ kind: "invalid_response" });

    expect(articleFetcher.fetch).not.toHaveBeenCalled();
  });

  it("uses item author as source identifier for aggregate feeds at any URL", async () => {
    const rssBody = `<?xml version="1.0"?>
      <rss><channel><title>聚合订阅</title>
        <item>
          <title>文章</title>
          <author>account-from-feed</author>
          <link>https://mp.weixin.qq.com/s/aggregate-one</link>
          <guid>aggregate-one</guid>
        </item>
      </channel></rss>`;
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(rssBody, { status: 200 }));
    const articleFetcher = { fetch: jest.fn().mockResolvedValue({
      title: "文章", author: "文章作者", sourceName: "公众号",
      sourceIdentifier: "account-from-article",
      canonicalUrl: "https://mp.weixin.qq.com/s/aggregate-one",
      contentHtml: "<p>正文</p>", contentMarkdown: "正文", fetchMethod: "http",
    }) } as unknown as WechatArticleFetcher;
    const provider = new RssProvider(articleFetcher);

    const aggregate = await provider.listLatest("https://rss.example.test/feed.xml", 10);
    expect(aggregate.documents[0]).toMatchObject({
      author: "文章作者",
      sourceIdentifier: "account-from-feed",
      sourceName: "account-from-feed",
      raw: { source_identifier: "account-from-feed" },
    });
  });

  it("reports an error when every candidate article fails", async () => {
    const rssBody = `<?xml version="1.0"?>
      <rss><channel><title>聚合订阅</title>
        <item>
          <title>文章</title>
          <author>account-from-feed</author>
          <link>https://mp.weixin.qq.com/s?__biz=abc&amp;mid=12&amp;idx=1&amp;sn=xyz&amp;chksm=signed</link>
        </item>
      </channel></rss>`;
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(rssBody, { status: 200 }));
    const articleFetcher = {
      fetch: jest.fn().mockRejectedValue(
        new WechatArticleFetchError("incomplete", "页面缺少标题或正文节点"),
      ),
    } as unknown as WechatArticleFetcher;

    await expect(new RssProvider(articleFetcher).listLatest("https://rss.example.test/feed.xml", 10))
      .rejects.toMatchObject({
        kind: "no_content",
        message: expect.stringContaining("incomplete: 1"),
      });
    expect(articleFetcher.fetch).toHaveBeenCalledWith(
      "https://mp.weixin.qq.com/s?__biz=abc&mid=12&idx=1&sn=xyz&chksm=signed",
    );
  });
});
