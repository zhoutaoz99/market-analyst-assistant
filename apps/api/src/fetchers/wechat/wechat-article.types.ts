export type WechatFetchMethod = "http" | "browser";

export type WechatFetchStatus =
  | "success"
  | "not_found"
  | "deleted"
  | "access_restricted"
  | "incomplete"
  | "network_error"
  | "parse_error";

export interface WechatArticle {
  canonicalUrl: string;
  title: string;
  sourceName: string;
  sourceIdentifier?: string;
  author?: string;
  publishedAt?: Date;
  contentHtml: string;
  contentMarkdown: string;
  fetchMethod: WechatFetchMethod;
}

export interface WechatParseResult {
  status: WechatFetchStatus;
  reason?: string;
  article?: Omit<WechatArticle, "fetchMethod">;
}

export class WechatArticleFetchError extends Error {
  constructor(
    public readonly kind: Exclude<WechatFetchStatus, "success"> | "invalid_url",
    message: string,
  ) {
    super(message);
  }
}
