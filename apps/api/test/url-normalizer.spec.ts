import { canonicalizeUrl } from "../src/documents/url-normalizer";

describe("canonicalizeUrl", () => {
  it("removes tracking parameters from canonical WeChat links", () => {
    expect(canonicalizeUrl("https://mp.weixin.qq.com/s/AbC_123?scene=1#from"))
      .toBe("https://mp.weixin.qq.com/s/AbC_123");
  });

  it("keeps identity parameters for legacy WeChat URLs", () => {
    const result = canonicalizeUrl(
      "https://mp.weixin.qq.com/s?scene=2&__biz=abc&mid=12&idx=1&sn=xyz",
    );
    expect(result).toContain("__biz=abc");
    expect(result).not.toContain("scene=");
  });
});

