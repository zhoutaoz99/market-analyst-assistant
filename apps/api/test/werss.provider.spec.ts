import { WeRssProvider } from "../src/providers/werss.provider";
import { SettingsService } from "../src/settings/settings.service";

const config = {
  baseUrl: "http://werss:8001",
  apiBasePath: "/api/v1/wx",
  accessKey: "access",
  secretKey: "secret",
  requestTimeoutMs: 1000,
};

describe("WeRssProvider", () => {
  const settings = {
    get: jest.fn().mockResolvedValue(config),
  } as unknown as SettingsService;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("explains how to configure missing API credentials without sending a request", async () => {
    const fetchMock = jest.spyOn(global, "fetch");
    const unconfiguredSettings = {
      get: jest.fn().mockResolvedValue({ ...config, accessKey: "", secretKey: "" }),
    } as unknown as SettingsService;

    await expect(new WeRssProvider(unconfiguredSettings).resolveSource("测试"))
      .rejects.toThrow("尚未配置 WeRSS API 凭据");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("turns a rejected AK/SK into an actionable authentication error", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(
      JSON.stringify({ detail: "Could not validate credentials" }),
      { status: 401 },
    ));

    await expect(new WeRssProvider(settings).resolveSource("测试"))
      .rejects.toThrow("扫码授权成功不能替代 AK/SK 配置");
  });

  it("maps the fakeid and WeRSS search avatar", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({
      code: 0,
      data: {
        list: [{
          fakeid: "MzA5MTY4MjYwNw==",
          nickname: "微康益生菌",
          signature: "简介",
          round_head_img: "https://example.com/avatar.png",
        }],
      },
    })));

    const result = await new WeRssProvider(settings).resolveSource("微康");

    expect(result[0]).toMatchObject({
      providerSourceId: "MzA5MTY4MjYwNw==",
      name: "微康益生菌",
      description: "简介",
      avatarUrl: "https://example.com/avatar.png",
    });
  });

  it("registers a search result and returns the internal WeRSS feed id", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({
      code: 0,
      data: {
        id: "MP_WXS_3091682607",
        faker_id: "MzA5MTY4MjYwNw==",
      },
    })));

    const result = await new WeRssProvider(settings).registerSource({
      providerSourceId: "MzA5MTY4MjYwNw==",
      name: "微康益生菌",
      description: "简介",
      avatarUrl: "https://example.com/avatar.png",
    });

    expect(result).toBe("MP_WXS_3091682607");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://werss:8001/api/v1/wx/mps",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          mp_id: "MzA5MTY4MjYwNw==",
          mp_name: "微康益生菌",
          mp_intro: "简介",
          avatar: "https://example.com/avatar.png",
        }),
      }),
    );
  });

  it("does not re-register an internal WeRSS feed id", async () => {
    const fetchMock = jest.spyOn(global, "fetch");

    await expect(new WeRssProvider(settings).registerSource({
      providerSourceId: "MP_WXS_3091682607",
      name: "微康益生菌",
    })).resolves.toBe("MP_WXS_3091682607");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deletes a subscription from WeRSS", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({
      code: 0,
      data: { id: "MP_WXS_3091682607" },
    })));

    await new WeRssProvider(settings).unregisterSource("MP_WXS_3091682607");

    expect(fetchMock).toHaveBeenCalledWith(
      "http://werss:8001/api/v1/wx/mps/MP_WXS_3091682607",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("reads cached articles when WeRSS throttles a refresh", async () => {
    const fetchMock = jest.spyOn(global, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 40402,
        message: "请不要频繁更新操作",
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 0,
        data: {
          list: [{
            id: "article-1",
            title: "测试文章",
            url: "https://mp.weixin.qq.com/s/test",
            content: "正文",
          }],
        },
      })));

    const result = await new WeRssProvider(settings).listLatest(
      "MP_WXS_3091682607",
      10,
      { refresh: true },
    );

    expect(result.refreshStatus).toBe("rate_limited");
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]).toMatchObject({ providerItemId: "article-1", title: "测试文章" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("waits for the asynchronous WeRSS refresh to populate its cache", async () => {
    const fetchMock = jest.spyOn(global, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, data: {} })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, data: { list: [] } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 0,
        data: {
          list: [{
            id: "article-2",
            title: "异步文章",
            url: "https://mp.weixin.qq.com/s/async",
            content: "正文",
          }],
        },
      })));

    const result = await new WeRssProvider(settings).listLatest(
      "MP_WXS_3091682607",
      10,
      { refresh: true, requireContent: true, waitForContentMs: 20, pollIntervalMs: 1 },
    );

    expect(result.refreshStatus).toBe("completed");
    expect(result.documents[0].title).toBe("异步文章");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("reports no_content with refresh diagnostics instead of guessing a rate limit", async () => {
    jest.spyOn(global, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 0,
        data: {
          total: 0,
          list: [],
          time_span: 12,
          mps: { sync_time: 1787210301, updated_at: "2026-08-20T15:18:21+08:00" },
        },
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, data: { list: [] } })));

    await expect(new WeRssProvider(settings).listLatest(
      "MP_WXS_3091682607",
      10,
      { refresh: true, requireContent: true, waitForContentMs: 0 },
    )).rejects.toMatchObject({
      kind: "no_content",
      message: expect.stringContaining("total=0"),
    });
  });

  it("keeps an explicit WeRSS throttle classified as rate_limited when the cache is empty", async () => {
    jest.spyOn(global, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 40402,
        message: "请不要频繁更新操作",
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, data: { list: [] } })));

    await expect(new WeRssProvider(settings).listLatest(
      "MP_WXS_3091682607",
      10,
      { refresh: true, requireContent: true, waitForContentMs: 0 },
    )).rejects.toMatchObject({
      kind: "rate_limited",
      message: expect.stringContaining("明确限制"),
    });
  });

  it("collects multiple WeRSS pages and keeps only articles inside the history window", async () => {
    const fetchMock = jest.spyOn(global, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 0,
        data: { sync_time: 10, updated_at: "2026-08-20T10:00:00" },
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, data: {} })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 0,
        data: { sync_time: 20, updated_at: "2026-08-20T10:00:01" },
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              id: "recent-1",
              title: "近一周文章一",
              url: "https://mp.weixin.qq.com/s/recent-1",
              content: "正文一",
              publish_time: 1787047200,
            },
            {
              id: "recent-2",
              title: "近一周文章二",
              url: "https://mp.weixin.qq.com/s/recent-2",
              content: "正文二",
              publish_time: 1786788000,
            },
            {
              id: "old-1",
              title: "窗口外文章",
              url: "https://mp.weixin.qq.com/s/old-1",
              content: "旧正文",
              publish_time: 1785578400,
            },
          ],
        },
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 0,
        data: { sync_time: 20, updated_at: "2026-08-20T10:00:01" },
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              id: "recent-1",
              title: "近一周文章一",
              url: "https://mp.weixin.qq.com/s/recent-1",
              content: "正文一",
              publish_time: 1787047200,
            },
            {
              id: "recent-2",
              title: "近一周文章二",
              url: "https://mp.weixin.qq.com/s/recent-2",
              content: "正文二",
              publish_time: 1786788000,
            },
            {
              id: "old-1",
              title: "窗口外文章",
              url: "https://mp.weixin.qq.com/s/old-1",
              content: "旧正文",
              publish_time: 1785578400,
            },
          ],
        },
      })));

    const result = await new WeRssProvider(settings).listHistory(
      "MP_WXS_3091682607",
      new Date("2026-08-13T00:00:00+08:00"),
      2,
      { waitForCompletionMs: 100, pollIntervalMs: 2, settleMs: 1, minimumWaitMs: 1 },
    );

    expect(result.refreshStatus).toBe("completed");
    expect(result.documents.map((item) => item.providerItemId)).toEqual(["recent-1", "recent-2"]);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "http://werss:8001/api/v1/wx/mps/update/MP_WXS_3091682607?start_page=0&end_page=2",
      expect.objectContaining({ method: "GET" }),
    );
  });
});
