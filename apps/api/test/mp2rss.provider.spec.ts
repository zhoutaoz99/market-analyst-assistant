import { WechatArticleFetcher } from "../src/fetchers/wechat/wechat-article-fetcher";
import { Mp2RssProvider } from "../src/providers/mp2rss.provider";
import { ProviderError } from "../src/providers/provider.types";
import { SettingsService } from "../src/settings/settings.service";

function mockSettings(overrides: Partial<{ baseUrl: string; feedKey: string }> = {}) {
  return {
    get: jest.fn().mockResolvedValue({
      baseUrl: "https://mp2rss.example.test",
      feedKey: "test-feed-key",
      ...overrides,
    }),
  } as unknown as SettingsService;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("Mp2RssProvider", () => {
  afterEach(() => jest.restoreAllMocks());

  it("reports healthy with total subscription count on healthCheck", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
      jsonResponse({ items: [], total: 12, page: 1, pageSize: 1 }),
    );
    const provider = new Mp2RssProvider(mockSettings(), {} as WechatArticleFetcher);

    await expect(provider.healthCheck()).resolves.toEqual({
      status: "healthy",
      message: "Mp2RSS 连接正常，当前账户已订阅 12 个公众号",
      totalSubscriptions: 12,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://mp2rss.example.test/open-api/subscriptions?sourceType=mp&page=1&pageSize=1",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer test-feed-key" }),
      }),
    );
  });

  it("returns auth_required when feed key is missing", async () => {
    const provider = new Mp2RssProvider(mockSettings({ feedKey: "" }), {} as WechatArticleFetcher);

    await expect(provider.healthCheck()).resolves.toMatchObject({
      status: "auth_required",
    });
    await expect(provider.listSubscriptions()).rejects.toMatchObject({
      kind: "auth_required",
    });
  });

  it("paginates MP subscriptions and ignores X items", async () => {
    const page1Items = Array.from({ length: 50 }, (_, index) => ({
      sourceType: "mp",
      mpId: 1000 + index,
      mpName: `公众号 ${index}`,
      mpAvatarUrl: null,
      createdAt: 1776553200000,
      mpLastArticleAt: 1776854096000,
    }));
    const fetchMock = jest.spyOn(global, "fetch")
      .mockResolvedValueOnce(jsonResponse({ items: page1Items, total: 52, page: 1, pageSize: 50 }))
      .mockResolvedValueOnce(jsonResponse({
        items: [
          {
            sourceType: "mp",
            mpId: 2001,
            mpName: "最后公众号",
            mpAvatarUrl: "https://img.example.test/a.png",
            createdAt: 1776553200000,
            mpLastArticleAt: null,
          },
          {
            sourceType: "x",
            xUserId: "44196397",
            xDisplayName: "Elon Musk",
            createdAt: 1776640000000,
          },
        ],
        total: 52,
        page: 2,
        pageSize: 50,
      }));
    const provider = new Mp2RssProvider(mockSettings(), {} as WechatArticleFetcher);

    const subscriptions = await provider.listSubscriptions();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(subscriptions).toHaveLength(51);
    expect(subscriptions[50]).toMatchObject({
      mpId: 2001,
      mpName: "最后公众号",
      mpAvatarUrl: "https://img.example.test/a.png",
      mpLastArticleAt: null,
      mpLastArticleAtMs: null,
    });
  });

  it("subscribes by article URL and identifies the new mpId via before/after diff", async () => {
    const fetchMock = jest.spyOn(global, "fetch")
      .mockResolvedValueOnce(jsonResponse({
        items: [{ sourceType: "mp", mpId: 101, mpName: "已有公众号", createdAt: 1776553200000, mpLastArticleAt: null }],
        total: 1,
        page: 1,
        pageSize: 50,
      }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse({
        items: [
          { sourceType: "mp", mpId: 101, mpName: "已有公众号", createdAt: 1776553200000, mpLastArticleAt: null },
          { sourceType: "mp", mpId: 202, mpName: "新订阅公众号", createdAt: 1776640000000, mpLastArticleAt: null },
        ],
        total: 2,
        page: 1,
        pageSize: 50,
      }));
    const wechatFetcher = { fetch: jest.fn() } as unknown as WechatArticleFetcher;
    const provider = new Mp2RssProvider(mockSettings(), wechatFetcher);

    const result = await provider.subscribeByArticleUrl("https://mp.weixin.qq.com/s/new-article");

    expect(result).toMatchObject({ mpId: 202, mpName: "新订阅公众号" });
    expect(wechatFetcher.fetch).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://mp2rss.example.test/open-api/subscriptions",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ articleUrl: "https://mp.weixin.qq.com/s/new-article" }),
      }),
    );
  });

  it("falls back to WechatArticleFetcher when subscribing an already-subscribed account returns idempotent 204", async () => {
    const existing = {
      items: [{ sourceType: "mp", mpId: 101, mpName: "半导体观察", createdAt: 1776553200000, mpLastArticleAt: null }],
      total: 1,
      page: 1,
      pageSize: 50,
    };
    jest.spyOn(global, "fetch")
      .mockResolvedValueOnce(jsonResponse(existing))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse(existing));
    const wechatFetcher = {
      fetch: jest.fn().mockResolvedValue({ sourceName: "半导体观察" }),
    } as unknown as WechatArticleFetcher;
    const provider = new Mp2RssProvider(mockSettings(), wechatFetcher);

    const result = await provider.subscribeByArticleUrl("https://mp.weixin.qq.com/s/existing-article");

    expect(result).toMatchObject({ mpId: 101, mpName: "半导体观察" });
    expect(wechatFetcher.fetch).toHaveBeenCalledWith("https://mp.weixin.qq.com/s/existing-article");
  });

  it("rejects non-WeChat article URLs before calling Mp2RSS", async () => {
    const fetchMock = jest.spyOn(global, "fetch");
    const provider = new Mp2RssProvider(mockSettings(), {} as WechatArticleFetcher);

    await expect(provider.subscribeByArticleUrl("https://example.com/post/1")).rejects.toBeInstanceOf(ProviderError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("unsubscribes a remote MP account via DELETE", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    const provider = new Mp2RssProvider(mockSettings(), {} as WechatArticleFetcher);

    await provider.unsubscribe("2234567");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://mp2rss.example.test/open-api/subscriptions/2234567",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("maps articles directly from contentMarkdown without duplicating body in raw receipt", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(jsonResponse({
      items: [
        {
          mpId: 2234567,
          articleId: "art-1",
          title: "晶圆厂扩产跟踪",
          summary: "微信原生导语",
          coverImageUrl: "https://mmbiz.qpic.cn/cover.jpg",
          originalUrl: "https://mp.weixin.qq.com/s/abc123?chksm=xyz&scene=1",
          contentMarkdown: "# 标题\n\n正文内容 ![](https://mmbiz.qpic.cn/1.jpg)",
          publishedAt: 1744886400000,
          updatedAt: 1744886500000,
        },
      ],
    }));
    const provider = new Mp2RssProvider(mockSettings(), {} as WechatArticleFetcher);

    const result = await provider.listLatest("2234567", 50);

    expect(result.refreshStatus).toBe("completed");
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]).toMatchObject({
      providerItemId: "art-1",
      providerSourceId: "2234567",
      title: "晶圆厂扩产跟踪",
      url: "https://mp.weixin.qq.com/s/abc123",
      contentHtml: "",
      contentMarkdown: "# 标题\n\n正文内容 ![](https://mmbiz.qpic.cn/1.jpg)",
      metadata: {
        mp2rss_summary: "微信原生导语",
        cover_image_url: "https://mmbiz.qpic.cn/cover.jpg",
        mp2rss_updated_at: new Date(1744886500000).toISOString(),
      },
    });
    expect(result.documents[0].raw).not.toHaveProperty("contentMarkdown");
    expect(result.documents[0].raw).not.toHaveProperty("content_markdown");
  });

  it("treats empty article lists for newly subscribed accounts as normal success", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(jsonResponse({ items: [] }));
    const provider = new Mp2RssProvider(mockSettings(), {} as WechatArticleFetcher);

    await expect(provider.listLatest("2234567", 50)).resolves.toEqual({
      documents: [],
      refreshStatus: "completed",
    });
  });

  it("paginates history and stops once reaching articles older than since", async () => {
    const since = new Date(1745000000000);
    const page1 = Array.from({ length: 100 }, (_, index) => ({
      mpId: 2234567,
      articleId: `p1-${index}`,
      title: `文章 ${index}`,
      summary: "",
      originalUrl: `https://mp.weixin.qq.com/s/p1_${index}`,
      contentMarkdown: "正文",
      publishedAt: 1746000000000 - index * 1000,
      updatedAt: 1746000000000 - index * 1000,
    }));
    const page2 = [
      {
        mpId: 2234567,
        articleId: "p2-new",
        title: "窗口内文章",
        summary: "",
        originalUrl: "https://mp.weixin.qq.com/s/p2_new",
        contentMarkdown: "正文",
        publishedAt: 1745100000000,
        updatedAt: 1745100000000,
      },
      {
        mpId: 2234567,
        articleId: "p2-old",
        title: "过期文章",
        summary: "",
        originalUrl: "https://mp.weixin.qq.com/s/p2_old",
        contentMarkdown: "正文",
        publishedAt: 1744000000000,
        updatedAt: 1744000000000,
      },
    ];
    const fetchMock = jest.spyOn(global, "fetch")
      .mockResolvedValueOnce(jsonResponse({ items: page1 }))
      .mockResolvedValueOnce(jsonResponse({ items: page2 }));
    const provider = new Mp2RssProvider(mockSettings(), {} as WechatArticleFetcher);

    const result = await provider.listHistory("2234567", since, 5);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.documents).toHaveLength(101);
    expect(result.documents.some((doc) => doc.providerItemId === "p2-old")).toBe(false);
  });

  it("parses Retry-After on 429 and maps 403/400/404 errors clearly", async () => {
    const provider = new Mp2RssProvider(mockSettings(), {} as WechatArticleFetcher);

    jest.spyOn(global, "fetch").mockResolvedValueOnce(
      jsonResponse({ errorMessage: "Too many requests" }, 429, { "Retry-After": "180" }),
    );
    await expect(provider.listLatest("2234567", 50)).rejects.toMatchObject({
      kind: "rate_limited",
      status: 429,
      retryAfterSec: 180,
    });

    jest.spyOn(global, "fetch").mockResolvedValueOnce(
      jsonResponse({ errorMessage: "Membership expired" }, 403),
    );
    await expect(provider.listLatest("2234567", 50)).rejects.toMatchObject({
      kind: "auth_required",
      status: 403,
    });

    jest.spyOn(global, "fetch").mockResolvedValueOnce(
      jsonResponse({ errorMessage: "MP account is not subscribed" }, 404),
    );
    await expect(provider.listLatest("2234567", 50)).rejects.toMatchObject({
      kind: "invalid_response",
      status: 404,
      message: "该公众号在 Mp2RSS 中未订阅或已取消订阅",
    });

    jest.spyOn(global, "fetch")
      .mockResolvedValueOnce(jsonResponse({ items: [], total: 0, page: 1, pageSize: 50 }))
      .mockResolvedValueOnce(jsonResponse({ errorMessage: "Subscription limit reached" }, 400));
    await expect(provider.subscribeByArticleUrl("https://mp.weixin.qq.com/s/quota")).rejects.toMatchObject({
      kind: "invalid_response",
      status: 400,
      message: expect.stringContaining("套餐上限"),
    });
  });
});
