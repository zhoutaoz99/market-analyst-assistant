export interface ProviderCapabilities {
  provider: string;
  supportsIncremental: boolean;
  supportsBackfill: boolean;
  supportsFullContent: boolean;
  supportsSourceSearch: boolean;
  supportsPush: boolean;
}

export interface ProviderSource {
  providerSourceId: string;
  name: string;
  description?: string;
  avatarUrl?: string;
  raw: Record<string, unknown>;
}

export interface ProviderDocument {
  providerItemId: string;
  providerSourceId: string;
  title: string;
  author?: string;
  url: string;
  publishedAt?: Date;
  contentHtml?: string;
  contentMarkdown?: string;
  metadata?: Record<string, unknown>;
  raw: Record<string, unknown>;
}

export interface ProviderListOptions {
  refresh?: boolean;
  requireContent?: boolean;
  waitForContentMs?: number;
  pollIntervalMs?: number;
  onProgress?: (progress: ProviderFetchProgress) => void;
}

export interface ProviderFetchProgress {
  completed: number;
  total: number;
}

export interface ProviderFetchResult {
  documents: ProviderDocument[];
  refreshStatus: "completed" | "rate_limited";
  message?: string;
}

export interface ProviderHistoryOptions {
  waitForCompletionMs?: number;
  pollIntervalMs?: number;
  settleMs?: number;
  minimumWaitMs?: number;
}

export interface ContentProvider {
  capabilities(): ProviderCapabilities;
  healthCheck(): Promise<{ status: string; message: string }>;
  resolveSource(query: string): Promise<ProviderSource[]>;
  listLatest(providerSourceId: string, limit: number, options?: ProviderListOptions): Promise<ProviderFetchResult>;
  listHistory(
    providerSourceId: string,
    since: Date,
    maxPages: number,
    options?: ProviderHistoryOptions,
  ): Promise<ProviderFetchResult>;
}

export type ProviderErrorKind =
  | "transient"
  | "auth_required"
  | "rate_limited"
  | "no_content"
  | "invalid_response";

export class ProviderError extends Error {
  constructor(
    public readonly kind: ProviderErrorKind,
    message: string,
    public readonly status?: number,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}
