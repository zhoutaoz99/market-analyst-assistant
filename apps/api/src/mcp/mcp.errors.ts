export type McpErrorCode =
  | "AUTH_MISSING_TOKEN"
  | "AUTH_INVALID_TOKEN"
  | "AUTH_TENANT_DISABLED"
  | "AUTH_SCOPE_DENIED"
  | "RATE_LIMITED"
  | "INVALID_ARGUMENT"
  | "SOURCE_NOT_FOUND"
  | "SOURCE_NOT_LINKED"
  | "SOURCE_DISABLED"
  | "LEASE_REQUIRED"
  | "LEASE_EXPIRED"
  | "LEASE_MISMATCH"
  | "LEASE_TOTAL_EXCEEDED"
  | "HOST_NOT_ALLOWED"
  | "PROFILE_VERSION_CONFLICT"
  | "INVALID_PROFILE"
  | "PAYLOAD_TOO_LARGE"
  | "ARTICLE_LIMIT_EXCEEDED"
  | "EMPTY_CONTENT"
  | "INVALID_PUBLISHED_AT"
  | "INTERNAL";

export class McpToolError extends Error {
  constructor(
    public readonly errorCode: McpErrorCode,
    message: string,
    public readonly retryable = false,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "McpToolError";
  }

  toPayload() {
    return {
      error_code: this.errorCode,
      message: this.message,
      retryable: this.retryable,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export interface McpToolCallResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError: boolean;
}

export function formatMcpToolSuccess(payload: Record<string, unknown>): McpToolCallResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError: false,
  };
}

export function formatMcpToolError(error: unknown): McpToolCallResult {
  const toolError = error instanceof McpToolError
    ? error
    : new McpToolError(
        "INTERNAL",
        error instanceof Error ? error.message.slice(0, 500) : "服务端内部异常",
        true,
      );
  return {
    content: [{ type: "text", text: JSON.stringify(toolError.toPayload()) }],
    isError: true,
  };
}
