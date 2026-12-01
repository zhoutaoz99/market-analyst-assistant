import { BadRequestException } from "@nestjs/common";
import {
  extractLeadingMarkdownTitle,
  normalizeReportDocument,
} from "../src/reports/report-document";

describe("report-document", () => {
  it("extracts leading ATX and Setext H1 titles and strips surrounding bold wrappers", () => {
    expect(
      extractLeadingMarkdownTitle("# **2026年12月01日 市场情报日报**\n\n## 一、统计口径\n内容"),
    ).toEqual({
      title: "2026年12月01日 市场情报日报",
      body: "## 一、统计口径\n内容",
    });

    expect(
      extractLeadingMarkdownTitle("半导体周报\n========\n\n## 核心摘要"),
    ).toEqual({
      title: "半导体周报",
      body: "## 核心摘要",
    });
  });

  it("derives title from leading H1 when no explicit title is passed", () => {
    const doc = normalizeReportDocument({
      contentMarkdown: "# 益生菌赛道日报\n\n## 一、统计口径\n- 16 篇文章",
    });
    expect(doc).toEqual({
      title: "益生菌赛道日报",
      contentMarkdown: "# 益生菌赛道日报\n\n## 一、统计口径\n- 16 篇文章",
    });
  });

  it("rewrites leading H1 when an explicit title override is supplied so both stay identical", () => {
    const doc = normalizeReportDocument({
      title: "市场情报日报 2026-12-01",
      contentMarkdown: "# 旧标题\n\n## 一、统计口径\n内容",
    });
    expect(doc).toEqual({
      title: "市场情报日报 2026-12-01",
      contentMarkdown: "# 市场情报日报 2026-12-01\n\n## 一、统计口径\n内容",
    });
  });

  it("prepends fallback title as H1 when markdown omits a leading H1", () => {
    const doc = normalizeReportDocument({
      contentMarkdown: "## 一、核心摘要\n本月行业稳健增长。",
      fallbackTitle: "2026年08月 市场情报月报",
    });
    expect(doc).toEqual({
      title: "2026年08月 市场情报月报",
      contentMarkdown: "# 2026年08月 市场情报月报\n\n## 一、核心摘要\n本月行业稳健增长。",
    });
  });

  it("throws when neither explicit/fallback title nor leading H1 is present", () => {
    expect(() =>
      normalizeReportDocument({
        contentMarkdown: "## 一、核心摘要\n没有主标题",
      }),
    ).toThrow(BadRequestException);
  });
});
