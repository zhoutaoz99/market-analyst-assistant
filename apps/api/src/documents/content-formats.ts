import * as cheerio from "cheerio";
import TurndownService = require("turndown");
import { gfm } from "turndown-plugin-gfm";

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
