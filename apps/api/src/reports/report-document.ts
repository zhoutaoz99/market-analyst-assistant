import { BadRequestException } from "@nestjs/common";

export interface NormalizedReportDocument {
  title: string;
  contentMarkdown: string;
}

function cleanHeadingText(raw: string): string {
  let text = raw.replace(/\r?\n/g, " ").trim();
  // Unwrap outer bold/italic wrappers if the entire heading was emphasized (e.g. **Title**)
  while (
    (text.startsWith("**") && text.endsWith("**") && text.length > 4) ||
    (text.startsWith("__") && text.endsWith("__") && text.length > 4)
  ) {
    text = text.slice(2, -2).trim();
  }
  return text.slice(0, 300);
}

/**
 * Extracts a document-level leading H1 (`# Title` or Setext `Title\n===`) from Markdown.
 * Returns null if the document does not start with an H1.
 */
export function extractLeadingMarkdownTitle(markdown: string): { title: string; body: string } | null {
  const cleaned = markdown.replace(/^\uFEFF/, "").replace(/^(?:[ \t]*\r?\n)+/, "");
  const lines = cleaned.split(/\r?\n/);
  if (!lines.length) return null;

  const atx = lines[0].match(/^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/);
  if (atx) {
    const title = cleanHeadingText(atx[1]);
    if (!title) return null;
    return {
      title,
      body: lines.slice(1).join("\n").replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd(),
    };
  }

  if (lines.length >= 2 && /^[ \t]*=+[ \t]*$/.test(lines[1])) {
    const title = cleanHeadingText(lines[0]);
    if (!title) return null;
    return {
      title,
      body: lines.slice(2).join("\n").replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd(),
    };
  }

  return null;
}

/**
 * Enforces the single-source-of-truth invariant for reports:
 * - `contentMarkdown` is always a complete Markdown document starting with `# <title>`.
 * - `title` is derived from the leading `# H1` (or overridden by an explicit `title`,
 *   which is written back to the leading `# H1` so both stay strictly identical).
 */
export function normalizeReportDocument(input: {
  contentMarkdown: string;
  title?: string | null;
  fallbackTitle?: string | null;
}): NormalizedReportDocument {
  const raw = input.contentMarkdown.replace(/^\uFEFF/, "").trim();
  if (!raw) {
    throw new BadRequestException("报告正文不能为空");
  }

  const leading = extractLeadingMarkdownTitle(raw);
  const explicitTitle = cleanHeadingText(input.title ?? "");
  const fallbackTitle = cleanHeadingText(input.fallbackTitle ?? "");
  const resolvedTitle = explicitTitle || leading?.title || fallbackTitle;

  if (!resolvedTitle) {
    throw new BadRequestException("报告正文首行需包含一级标题（# 标题），或指定报告标题");
  }

  const body = leading ? leading.body : raw;
  const contentMarkdown = body ? `# ${resolvedTitle}\n\n${body}` : `# ${resolvedTitle}`;

  return {
    title: resolvedTitle,
    contentMarkdown,
  };
}
