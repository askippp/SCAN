interface Bucket {
  points: number;
  resetAt: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * The handlers depend on this interface, not on a specific store, so the
 * in-memory limiter below can be replaced by a shared one (Redis, Upstash,
 * a database) without touching any route.
 */
export interface RateLimiter {
  check(key: string, cost?: number): RateLimitResult | Promise<RateLimitResult>;
}

/**
 * Fixed-window, IN-MEMORY limiter.
 *
 * IMPORTANT LIMITATION: the counters live inside one server process. On
 * serverless or multi-instance hosting each instance keeps its own counters
 * (and they reset on a cold start), so this only gives best-effort protection
 * against bursts. For a hard limit use a shared store behind the same
 * interface, or the hosting platform's own rate limiting / WAF.
 */
export function createRateLimiter(points: number, windowMs: number, now: () => number = Date.now): RateLimiter {
  const buckets = new Map<string, Bucket>();

  return {
    check(key, cost = 1) {
      const current = now();

      if (buckets.size > 5000) {
        for (const [bucketKey, bucket] of buckets) {
          if (bucket.resetAt <= current) buckets.delete(bucketKey);
        }
      }

      const existing = buckets.get(key);
      if (!existing || existing.resetAt <= current) {
        buckets.set(key, { points: cost, resetAt: current + windowMs });
        return { allowed: cost <= points, retryAfterSeconds: cost <= points ? 0 : Math.ceil(windowMs / 1000) };
      }

      if (existing.points + cost > points) {
        return { allowed: false, retryAfterSeconds: Math.ceil((existing.resetAt - current) / 1000) };
      }

      existing.points += cost;
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

let sharedLimiter: RateLimiter | null = null;

/** Process-wide default limiter, created on first use from the runtime config. */
export function getDefaultRateLimiter(points: number, windowMs: number): RateLimiter {
  sharedLimiter ??= createRateLimiter(points, windowMs);
  return sharedLimiter;
}
