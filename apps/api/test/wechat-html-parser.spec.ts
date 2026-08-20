import { WechatHtmlParser } from "../src/fetchers/wechat/wechat-html-parser";

describe("WechatHtmlParser", () => {
  const parser = new WechatHtmlParser();

  it("parses and cleans a classic WeChat article page", () => {
    const result = parser.parse(`
      <html><head>
        <meta property="og:title" content="备用标题">
        <meta property="og:url" content="https://mp.weixin.qq.com/s/Test_123?scene=1">
      </head><body>
        <h1 id="activity-name">芯片行业周报</h1>
        <a id="js_name">产业观察</a>
        <em id="publish_time">2026年8月20日 10:30</em>
        <div id="js_content">
          <p>这是用于验证正文抽取的第一段内容，包含足够多的中文字符，以确保它会被判断为一篇完整的微信公众号文章。</p>
          <h2 style="color: rgb(235, 0, 40); text-align: center">行业动态</h2>
          <p>这是第二段正文，介绍企业扩产、市场变化和行业趋势。</p>
          <img src="data:image/svg+xml,placeholder" data-src="https://mmbiz.qpic.cn/test/image.jpg" alt="图表">
          <div class="qr_code_pc">关注二维码不应保留</div>
          <script>alert('remove')</script>
        </div>
        <script>var biz = "MzA123456";</script>
      </body></html>
    `, "https://mp.weixin.qq.com/s/Test_123?from=timeline");

    expect(result.status).toBe("success");
    expect(result.article).toMatchObject({
      title: "芯片行业周报",
      sourceName: "产业观察",
      sourceIdentifier: "MzA123456",
      canonicalUrl: "https://mp.weixin.qq.com/s/Test_123",
    });
    expect(result.article?.publishedAt?.toISOString()).toBe("2026-08-20T02:30:00.000Z");
    expect(result.article?.contentHtml).toContain('src="https://mmbiz.qpic.cn/test/image.jpg"');
    expect(result.article?.contentHtml).not.toContain("data-src");
    expect(result.article?.contentHtml).not.toContain("关注二维码");
    expect(result.article?.contentMarkdown).toContain("## 行业动态");
    expect(result.article?.contentMarkdown).not.toContain("![");
    expect(result.article?.contentMarkdown).not.toContain("mmbiz.qpic.cn");
    expect(result.article?.contentHtml).toContain("行业动态</h2>");
    expect(result.article?.contentHtml).toContain("style=");
  });

  it("falls back to metadata and JavaScript variables", () => {
    const result = parser.parse(`
      <meta property="og:title" content="来自 OpenGraph 的标题">
      <meta name="author" content="数据前沿">
      <div class="rich_media_content">
        <p>当经典节点不存在时，解析器仍应识别备用正文结构。这一段需要超过最小正文长度，避免被误判为不完整页面。</p>
        <p>这里再补充一段有效正文内容，用于验证解析器的选择器回退链。</p>
      </div>
      <script>var ct = "1787184000";</script>
    `, "https://mp.weixin.qq.com/s/Fallback_1");

    expect(result.status).toBe("success");
    expect(result.article?.title).toBe("来自 OpenGraph 的标题");
    expect(result.article?.sourceName).toBe("数据前沿");
    expect(result.article?.publishedAt).toBeInstanceOf(Date);
    expect(result.article?.sourceIdentifier).toMatch(/^name:/);
  });

  it("parses content from QMTPL SSR data", () => {
    const data = JSON.stringify({ article: {
      title: "SSR 文章标题",
      nickname: "新页面公众号",
      publish_time: 1787184000,
      content_html: "<p>这是从 SSR 数据中提取的公众号文章正文，正文长度足够用于通过完整性校验。</p><p>第二段继续提供行业信息和市场数据。</p>",
    } });
    const result = parser.parse(
      `<html><body><script>window.__QMTPL_SSR_DATA__ = ${data};</script></body></html>`,
      "https://mp.weixin.qq.com/s/Ssr_1",
    );

    expect(result.status).toBe("success");
    expect(result.article).toMatchObject({ title: "SSR 文章标题", sourceName: "新页面公众号" });
    expect(result.article?.contentMarkdown).toContain("这是从 SSR 数据中提取");
  });

  it("recognizes an access restriction page", () => {
    const result = parser.parse(
      "<html><body><h2>当前环境异常</h2><p>完成验证后即可继续访问</p></body></html>",
      "https://mp.weixin.qq.com/s/Restricted_1",
    );
    expect(result).toMatchObject({ status: "access_restricted" });
  });
});
