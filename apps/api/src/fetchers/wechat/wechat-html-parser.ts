import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import * as cheerio from "cheerio";
import { htmlToMarkdownWithoutImages } from "../../documents/content-formats";
import { canonicalizeUrl } from "../../documents/url-normalizer";
import { WechatParseResult } from "./wechat-article.types";

type JsonObject = Record<string, unknown>;

const restrictedMarkers = [
  "当前环境异常",
  "访问过于频繁",
  "操作频繁",
  "请在微信客户端打开链接",
  "完成验证后即可继续访问",
];

const deletedMarkers = [
  "此内容已被发布者删除",
  "该内容已被发布者删除",
  "内容已删除",
  "该内容已被删除",
];

@Injectable()
export class WechatHtmlParser {
  parse(html: string, inputUrl: string): WechatParseResult {
    try {
      const pageText = this.compactText(cheerio.load(html).root().text());
      if (deletedMarkers.some((marker) => pageText.includes(marker))) {
        return { status: "deleted", reason: "该文章已被发布者删除或暂不可访问" };
      }
      if (restrictedMarkers.some((marker) => pageText.includes(marker))) {
        return { status: "access_restricted", reason: "微信限制了当前环境访问该文章" };
      }

      const $ = cheerio.load(html);
      const ssr = this.extractSsrData(html);
      const title = this.first([
        $("#activity-name").first().text(),
        $('meta[property="og:title"]').attr("content"),
        $('meta[name="twitter:title"]').attr("content"),
        this.extractJsVariable(html, ["msg_title", "title"]),
        this.findDeepString(ssr, ["title", "msg_title"]),
      ]);
      const sourceName = this.first([
        $("#js_name").first().text(),
        $(".rich_media_meta_nickname").first().text(),
        $('meta[name="author"]').attr("content"),
        this.extractJsVariable(html, ["nickname", "author_name"]),
        this.findDeepString(ssr, ["nickname", "source_name", "author_name"]),
      ]);
      const author = this.first([
        $("#js_author_name").first().text(),
        this.extractJsVariable(html, ["author", "author_name"]),
        this.findDeepString(ssr, ["author", "author_name"]),
        sourceName,
      ]);
      const publishedValue = this.first([
        $("#publish_time").first().text(),
        $('meta[property="article:published_time"]').attr("content"),
        this.extractJsVariable(html, ["publish_time", "ct", "create_time"]),
        this.findDeepString(ssr, ["publish_time", "published_at", "create_time", "ct"]),
      ]);
      const domContent = $("#js_content, .rich_media_content").first().html();
      const ssrContent = this.findDeepString(ssr, [
        "content_html",
        "contentHtml",
        "article_content",
        "articleContent",
        "content",
      ]);
      const content = this.cleanContent(domContent || ssrContent || "");

      if (!title || !content.contentHtml) {
        return { status: "incomplete", reason: "页面缺少标题或正文节点" };
      }
      if (content.validationText.length < 50) {
        return { status: "incomplete", reason: "文章正文过短，可能尚未完整渲染" };
      }

      const canonicalUrl = canonicalizeUrl(
        this.first([
          $('link[rel="canonical"]').attr("href"),
          $('meta[property="og:url"]').attr("content"),
          inputUrl,
        ]) || inputUrl,
      );
      const sourceIdentifier = this.extractSourceIdentifier(html, canonicalUrl, sourceName);
      return {
        status: "success",
        article: {
          canonicalUrl,
          title,
          sourceName: sourceName || author || "未知公众号",
          sourceIdentifier,
          author: author || sourceName || undefined,
          publishedAt: this.parsePublishedAt(publishedValue),
          contentHtml: content.contentHtml,
          contentMarkdown: content.contentMarkdown,
        },
      };
    } catch (error) {
      return {
        status: "parse_error",
        reason: error instanceof Error ? error.message : "文章页面解析失败",
      };
    }
  }

  private cleanContent(contentHtml: string) {
    if (!contentHtml.trim()) {
      return { contentHtml: "", contentMarkdown: "", validationText: "" };
    }
    const $ = cheerio.load(`<div id="__article_root">${contentHtml}</div>`);
    const root = $("#__article_root");
    root.find("script, style, iframe, noscript, form, button, svg, canvas, object, embed, audio, video, source, link, meta").remove();
    root.find([
      ".js_ad_link",
      ".wx_profile_card",
      ".weui-wa-hotarea",
      ".rich_media_tool",
      ".qr_code_pc",
      "[data-role='guide']",
      "[data-role='ad']",
    ].join(",")).remove();

    root.find("img").each((_index, element) => {
      const image = $(element);
      const source = this.first([
        image.attr("data-src"),
        image.attr("data-original"),
        image.attr("data-backsrc"),
        image.attr("src"),
      ]);
      if (!source || !/^https?:\/\//i.test(source)) {
        image.remove();
        return;
      }
      image.attr("src", source);
      image.removeAttr("data-src data-original data-backsrc srcset data-ratio data-w");
    });

    root.find("*").each((_index, element) => {
      const node = $(element);
      for (const attribute of Object.keys(element.attribs ?? {})) {
        if (/^on/i.test(attribute) || ["srcdoc", "formaction", "contenteditable"].includes(attribute.toLowerCase())) {
          node.removeAttr(attribute);
        }
      }
    });

    root.find("a").each((_index, element) => {
      const anchor = $(element);
      const href = anchor.attr("href")?.trim();
      if (href && !/^(https?:\/\/|#)/i.test(href)) anchor.removeAttr("href");
      anchor.attr("target", "_blank");
      anchor.attr("rel", "noopener noreferrer");
    });

    const textRoot = root.clone();
    textRoot.find("br").replaceWith("\n");
    textRoot.find("p, h1, h2, h3, h4, h5, h6, li, blockquote, tr, pre").each((_index, element) => {
      $(element).prepend("\n").append("\n");
    });
    const validationText = textRoot.text()
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    const normalizedHtml = root.html()?.trim() ?? "";
    const contentMarkdown = htmlToMarkdownWithoutImages(normalizedHtml);
    return { contentHtml: normalizedHtml, contentMarkdown, validationText };
  }

  private extractSourceIdentifier(html: string, canonicalUrl: string, sourceName: string) {
    const candidates: Array<string | undefined> = [];
    for (const value of [canonicalUrl, this.extractMetaUrl(html)]) {
      if (!value) continue;
      try { candidates.push(new URL(value).searchParams.get("__biz") ?? undefined); } catch { /* ignore */ }
    }
    candidates.push(this.extractJsVariable(html, ["biz", "user_name", "fakeid"]));
    const identifier = this.first(candidates);
    if (identifier) return identifier;
    if (!sourceName) return undefined;
    return `name:${createHash("sha256").update(sourceName.toLocaleLowerCase("zh-CN")).digest("hex").slice(0, 24)}`;
  }

  private extractMetaUrl(html: string) {
    const $ = cheerio.load(html);
    return this.first([
      $('meta[property="og:url"]').attr("content"),
      $('link[rel="canonical"]').attr("href"),
    ]);
  }

  private parsePublishedAt(value?: string) {
    if (!value) return undefined;
    const trimmed = value.trim();
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      const date = new Date(numeric < 10_000_000_000 ? numeric * 1000 : numeric);
      return Number.isNaN(date.getTime()) ? undefined : date;
    }
    const chinese = trimmed.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s+(\d{1,2}):(\d{2}))?/);
    const normalized = chinese
      ? `${chinese[1]}-${chinese[2].padStart(2, "0")}-${chinese[3].padStart(2, "0")}T${(chinese[4] ?? "00").padStart(2, "0")}:${chinese[5] ?? "00"}:00+08:00`
      : trimmed;
    const date = new Date(normalized);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }

  private extractJsVariable(html: string, names: string[]) {
    for (const name of names) {
      const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const prefix = `(?:var|let|const)?\\s*(?:window\\.)?${escapedName}\\s*=\\s*`;
      const quoted = html.match(new RegExp(`${prefix}("(?:\\\\.|[^"\\\\])*")`, "i"))
        ?? html.match(new RegExp(`${prefix}('(?:\\\\.|[^'\\\\])*')`, "i"));
      if (quoted?.[1]) {
        const decoded = this.decodeJsString(quoted[1]);
        if (decoded) return decoded;
      }
      const numeric = html.match(new RegExp(`${prefix}(\\d{9,13})(?:\\s*;|\\s*,)`, "i"));
      if (numeric?.[1]) return numeric[1];
    }
    return undefined;
  }

  private decodeJsString(quoted: string) {
    const quote = quoted[0];
    const raw = quoted.slice(1, -1);
    try {
      if (quote === '"') return this.decodeEntities(JSON.parse(quoted) as string);
    } catch { /* use the conservative decoder below */ }
    return this.decodeEntities(raw
      .replace(/\\u([0-9a-f]{4})/gi, (_match, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
      .replace(/\\x([0-9a-f]{2})/gi, (_match, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
      .replace(/\\([\\'"/])/g, "$1")
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\t/g, "\t"));
  }

  private extractSsrData(html: string): JsonObject | undefined {
    for (const marker of ["window.__QMTPL_SSR_DATA__", "__QMTPL_SSR_DATA__"]) {
      const markerIndex = html.indexOf(marker);
      if (markerIndex < 0) continue;
      const start = html.indexOf("{", markerIndex + marker.length);
      if (start < 0) continue;
      const serialized = this.readBalancedObject(html, start);
      if (!serialized) continue;
      try {
        const parsed = JSON.parse(serialized) as unknown;
        if (this.isObject(parsed)) return parsed;
      } catch { /* another extractor can still succeed */ }
    }
    return undefined;
  }

  private readBalancedObject(input: string, start: number) {
    let depth = 0;
    let quote = "";
    let escaped = false;
    for (let index = start; index < input.length; index += 1) {
      const character = input[index];
      if (quote) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === quote) quote = "";
        continue;
      }
      if (character === '"' || character === "'") { quote = character; continue; }
      if (character === "{") depth += 1;
      if (character === "}") {
        depth -= 1;
        if (depth === 0) return input.slice(start, index + 1);
      }
    }
    return undefined;
  }

  private findDeepString(value: unknown, keys: string[]) {
    if (!this.isObject(value)) return undefined;
    const wanted = new Set(keys.map((key) => key.toLowerCase()));
    const queue: unknown[] = [value];
    let visited = 0;
    while (queue.length && visited < 1000) {
      visited += 1;
      const current = queue.shift();
      if (!this.isObject(current)) continue;
      for (const [key, child] of Object.entries(current)) {
        if (wanted.has(key.toLowerCase()) && (typeof child === "string" || typeof child === "number")) {
          const result = String(child).trim();
          if (result) return result;
        }
      }
      for (const child of Object.values(current)) {
        if (this.isObject(child)) queue.push(child);
        else if (Array.isArray(child)) queue.push(...child.filter((item) => this.isObject(item)));
      }
    }
    return undefined;
  }

  private first(values: Array<string | null | undefined>) {
    for (const value of values) {
      const compact = this.compactText(value ?? "");
      if (compact) return compact;
    }
    return "";
  }

  private compactText(value: string) {
    return this.decodeEntities(value).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  }

  private decodeEntities(value: string) {
    if (!value || !value.includes("&")) return value;
    return cheerio.load(`<span>${value}</span>`)("span").text();
  }

  private readonly isObject = (value: unknown): value is JsonObject =>
    typeof value === "object" && value !== null && !Array.isArray(value);
}
