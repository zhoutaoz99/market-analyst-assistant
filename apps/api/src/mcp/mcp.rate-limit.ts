import { Injectable } from "@nestjs/common";

interface BucketState {
  tokens: number;
  lastRefillMs: number;
  lastSeenMs: number;
}

export interface RateLimitCheck {
  allowed: boolean;
  retryAfterSec: number;
}

const WINDOW_MS = 60_000;
const STALE_BUCKET_MS = 15 * 60_000;
const MAX_BUCKETS = 10_000;

@Injectable()
export class McpRateLimiter {
  private readonly buckets = new Map<string, BucketState>();
  private checkCounter = 0;

  checkTokenGlobal(tokenId: string, nowMs = Date.now()): RateLimitCheck {
    return this.consume(`tok:${tokenId}`, 120, nowMs);
  }

  checkTool(tokenId: string, toolName: string, nowMs = Date.now()): RateLimitCheck {
    if (toolName === "ingest_articles") {
      return this.consume(`tool:${tokenId}:ingest_articles`, 60, nowMs);
    }
    if (toolName === "delete_document") {
      return this.consume(`tool:${tokenId}:delete_document`, 10, nowMs);
    }
    if (toolName === "delete_documents") {
      return this.consume(`tool:${tokenId}:delete_documents`, 5, nowMs);
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  checkAuthFailureIp(ipAddress: string | null | undefined, nowMs = Date.now()): RateLimitCheck {
    const key = ipAddress?.trim() || "unknown";
    return this.peek(`authfail:${key}`, 20, nowMs);
  }

  recordAuthFailureIp(ipAddress: string | null | undefined, nowMs = Date.now()): RateLimitCheck {
    const key = ipAddress?.trim() || "unknown";
    return this.consume(`authfail:${key}`, 20, nowMs);
  }

  private peek(key: string, capacity: number, nowMs: number): RateLimitCheck {
    const bucket = this.buckets.get(key);
    if (!bucket) return { allowed: true, retryAfterSec: 0 };
    this.refill(bucket, capacity, nowMs);
    if (bucket.tokens >= 1) {
      return { allowed: true, retryAfterSec: 0 };
    }
    const refillRatePerMs = capacity / WINDOW_MS;
    const waitMs = Math.ceil((1 - bucket.tokens) / refillRatePerMs);
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) };
  }

  private consume(key: string, capacity: number, nowMs: number): RateLimitCheck {
    this.checkCounter += 1;
    if (this.checkCounter % 200 === 0 || this.buckets.size > MAX_BUCKETS) {
      this.prune(nowMs);
    }
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: capacity, lastRefillMs: nowMs, lastSeenMs: nowMs };
      this.buckets.set(key, bucket);
    } else {
      this.refill(bucket, capacity, nowMs);
    }
    bucket.lastSeenMs = nowMs;

    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { allowed: true, retryAfterSec: 0 };
    }

    const refillRatePerMs = capacity / WINDOW_MS;
    const waitMs = Math.ceil((1 - bucket.tokens) / refillRatePerMs);
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) };
  }

  private refill(bucket: BucketState, capacity: number, nowMs: number) {
    const elapsed = Math.max(0, nowMs - bucket.lastRefillMs);
    if (elapsed <= 0) return;
    const added = (elapsed / WINDOW_MS) * capacity;
    bucket.tokens = Math.min(capacity, bucket.tokens + added);
    bucket.lastRefillMs = nowMs;
  }

  private prune(nowMs: number) {
    for (const [key, state] of this.buckets.entries()) {
      if (nowMs - state.lastSeenMs > STALE_BUCKET_MS) {
        this.buckets.delete(key);
      }
    }
  }
}
