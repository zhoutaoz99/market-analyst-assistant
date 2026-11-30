import { HttpException, HttpStatus, Injectable } from "@nestjs/common";

interface Bucket {
  timestamps: number[];
}

@Injectable()
export class AuthRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private lastPruneAt = 0;

  assertAllowed(key: string, maxRequests: number, windowMs: number, message = "请求过于频繁，请稍后重试"): void {
    const now = Date.now();
    this.pruneIfNeeded(now, windowMs);
    const cutoff = now - windowMs;
    const bucket = this.buckets.get(key) ?? { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);
    if (bucket.timestamps.length >= maxRequests) {
      const oldest = bucket.timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: `${message}（约 ${retryAfterSec} 秒后重试）`,
          retryAfterSec,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    bucket.timestamps.push(now);
    this.buckets.set(key, bucket);
  }

  private pruneIfNeeded(now: number, windowMs: number) {
    if (now - this.lastPruneAt < 60_000 && this.buckets.size < 2000) return;
    this.lastPruneAt = now;
    const cutoff = now - Math.max(windowMs, 10 * 60_000);
    for (const [k, bucket] of this.buckets.entries()) {
      const active = bucket.timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(k);
      } else {
        bucket.timestamps = active;
      }
    }
  }
}
