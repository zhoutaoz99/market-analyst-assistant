import { htmlToMarkdownWithoutImages, stripMarkdownImages } from "../src/documents/content-formats";

describe("content formats", () => {
  it("converts HTML to Markdown without image content", () => {
    const markdown = htmlToMarkdownWithoutImages(`
      <h2>市场动态</h2>
      <p>图片前</p>
      <picture><source srcset="https://example.com/a.webp"><img src="https://example.com/a.jpg" alt="走势图"></picture>
      <p>图片后</p>
    `);

    expect(markdown).toContain("## 市场动态");
    expect(markdown).toContain("图片前");
    expect(markdown).toContain("图片后");
    expect(markdown).not.toContain("![");
    expect(markdown).not.toContain("example.com");
    expect(markdown).not.toContain("走势图");
  });

  it("removes inline and referenced images without deleting following content", () => {
    const markdown = stripMarkdownImages(`
开头 ![图表](https://example.com/chart_(1).png "标题") 后续 [普通链接](https://example.com/report)。

![封面][COVER]

[cover]: https://example.com/cover.jpg
[normal]: https://example.com/normal

结尾 [引用链接][normal]
    `);

    expect(markdown).toContain("后续 [普通链接](https://example.com/report)");
    expect(markdown).toContain("[normal]: https://example.com/normal");
    expect(markdown).toContain("结尾 [引用链接][normal]");
    expect(markdown).not.toContain("![");
    expect(markdown).not.toContain("cover.jpg");
    expect(markdown).not.toContain("chart_(1).png");
  });
});
