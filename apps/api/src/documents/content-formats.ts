import * as cheerio from "cheerio";
import TurndownService = require("turndown");
import { gfm } from "turndown-plugin-gfm";

export function sanitizeArticleHtml(html: string) {
  if (!html.trim()) return "";
  const $ = cheerio.load(`<div id="__sanitize_root">${html}</div>`);
  const root = $("#__sanitize_root");
  root.find("script, style, iframe, object, embed, form, noscript").remove();
  root.find("*").each((_index, element) => {
    const node = $(element);
    const attribs = element.attribs ?? {};
    for (const [attr, rawValue] of Object.entries(attribs)) {
      const lower = attr.toLowerCase();
      if (
        lower.startsWith("on")
        || lower === "srcdoc"
        || lower === "formaction"
        || lower === "contenteditable"
      ) {
        node.removeAttr(attr);
        continue;
      }
      if (lower === "href" || lower === "src") {
        const trimmed = String(rawValue ?? "").trim();
        if (/^(?:javascript|vbscript|data):/i.test(trimmed)) {
          node.removeAttr(attr);
        }
      }
    }
  });
  return root.html()?.trim() ?? "";
}

export function htmlToMarkdownWithoutImages(html: string) {
  if (!html.trim()) return "";
  const $ = cheerio.load(`<div id="__markdown_root">${html}</div>`);
  const root = $("#__markdown_root");
  root.find("img, picture, source, svg, canvas, script, style, iframe, noscript").remove();
  const turndown = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
    strongDelimiter: "**",
  });
  turndown.use(gfm);
  return stripMarkdownImages(turndown.turndown(root.html() ?? ""));
}

export function stripMarkdownImages(markdown: string) {
  const imageReferenceIds = new Set<string>();
  const normalizeReferenceId = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
  let cleaned = markdown
    .replace(/!\[([^\]\n]*)\]\[([^\]\n]*)\]/g, (_match, alt: string, id: string) => {
      imageReferenceIds.add(normalizeReferenceId(id || alt));
      return "";
    })
    .replace(/!\[[^\]\n]*\]\((?:\\.|[^()\\\n]|\([^()\n]*\))*\)/g, "")
    .replace(/!\[([^\]\n]*)\]/g, (_match, alt: string) => {
      imageReferenceIds.add(normalizeReferenceId(alt));
      return "";
    });
  if (imageReferenceIds.size) {
    cleaned = cleaned
      .split("\n")
      .filter((line) => {
        const definition = line.match(/^\s{0,3}\[([^\]]+)\]:\s*\S+/);
        return !definition || !imageReferenceIds.has(normalizeReferenceId(definition[1]));
      })
      .join("\n");
  }
  return cleaned
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
