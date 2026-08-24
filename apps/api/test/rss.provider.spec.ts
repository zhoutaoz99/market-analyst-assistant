import { WechatArticleFetcher } from "../src/fetchers/wechat/wechat-article-fetcher";
import { RssProvider } from "../src/providers/rss.provider";

describe("RssProvider", () => {
  afterEach(() => jest.restoreAllMocks());

  it("uses only original WeChat links and delegates all article parsing", async () => {
    const rssBody = `<?xml version="1.0"?>
      <rss><channel><title>测试公众号</title>
        <item>
          <title>RSS 标题不作为正文解析结果</title>
          <link>https://mp.weixin.qq.com/s/article-one?utm_source=rss</link>
          <guid>feed-guid-one</guid>
          <description><![CDATA[<p>这段 RSS 全文必须被忽略</p>]]></description>
          <content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[RSS FULL CONTENT]]></content:encoded>
        </item>
        <item><link>https://example.com/not-wechat</link></item>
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

    const result = await provider.listLatest("https://rss.example.test/feed.xml", 10);

    expect(articleFetcher.fetch).toHaveBeenCalledTimes(1);
    expect(articleFetcher.fetch).toHaveBeenCalledWith("https://mp.weixin.qq.com/s/article-one");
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
  });

  it("supports Atom href links and removes duplicate article URLs", async () => {
    const atom = `<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Feed</title>
        <entry><id>one</id><link href="https://mp.weixin.qq.com/s/same" /></entry>
        <entry><id>two</id><link href="https://mp.weixin.qq.com/s/same?from=timeline" /></entry>
      </feed>`;
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(atom, { status: 200 }));
    const articleFetcher = { fetch: jest.fn().mockResolvedValue({
      title: "文章", sourceName: "公众号", canonicalUrl: "https://mp.weixin.qq.com/s/same",
      contentHtml: "<p>正文</p>", contentMarkdown: "正文", fetchMethod: "http",
    }) } as unknown as WechatArticleFetcher;

    await new RssProvider(articleFetcher).listLatest("https://rss.example.test/atom", 10);

    expect(articleFetcher.fetch).toHaveBeenCalledTimes(1);
  });
});
