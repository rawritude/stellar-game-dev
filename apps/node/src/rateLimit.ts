import type { NextFunction, Request, RequestHandler, Response } from 'express';

export interface RateLimiterOptions {
  /** Refill window duration in milliseconds. */
  windowMs: number;
  /** Maximum burst / requests allowed per window per client key. */
  max: number;
  /** Human-readable route label included in 429 responses. */
  label: string;
  /** Optional custom key extractor (defaults to client IP). */
  keyGenerator?: (req: Request) => string;
}

interface BucketEntry {
  tokens: number;
  lastRefill: number;
}

export function getClientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function getVerifiedAddressOrIpKey(req: Request): string {
  const auth = (req as Request & { stellarAuth?: { ok?: boolean; address?: string } }).stellarAuth;
  if (auth?.ok && typeof auth.address === 'string' && auth.address.trim()) {
    return `addr:${auth.address.trim()}`;
  }
  return `ip:${getClientIp(req)}`;
}

function defaultKeyGenerator(req: Request): string {
  return getClientIp(req);
}

/**
 * Zero-dependency per-IP in-memory token-bucket rate limiter middleware.
 *
 * - Refills continuously at `max / windowMs` tokens per ms up to `max`.
 * - Prunes stale entries automatically via an `.unref()` interval timer.
 * - Bypassed cleanly when `process.env.DISABLE_RATE_LIMIT === '1'` (e.g. load tests).
 */
export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  const { windowMs, max, label, keyGenerator = defaultKeyGenerator } = options;
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new Error(`Invalid rate limiter windowMs: ${String(windowMs)}`);
  }
  if (!Number.isFinite(max) || max <= 0) {
    throw new Error(`Invalid rate limiter max: ${String(max)}`);
  }

  const refillRatePerMs = max / windowMs;
  const buckets = new Map<string, BucketEntry>();

  const pruneIntervalMs = Math.min(Math.max(windowMs, 10_000), 300_000);
  const pruneTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets) {
      if (now - entry.lastRefill >= windowMs) {
        buckets.delete(key);
      }
    }
  }, pruneIntervalMs);
  pruneTimer.unref?.();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (process.env.DISABLE_RATE_LIMIT === '1') {
      next();
      return;
    }

    const now = Date.now();
    const key = keyGenerator(req);
    let entry = buckets.get(key);
    if (!entry) {
      entry = { tokens: max, lastRefill: now };
      buckets.set(key, entry);
    } else {
      const elapsed = Math.max(0, now - entry.lastRefill);
      entry.tokens = Math.min(max, entry.tokens + elapsed * refillRatePerMs);
      entry.lastRefill = now;
    }

    res.setHeader('X-RateLimit-Limit', String(max));

    if (entry.tokens >= 1) {
      entry.tokens -= 1;
      const msUntilFull = (max - entry.tokens) / refillRatePerMs;
      res.setHeader('X-RateLimit-Remaining', String(Math.floor(entry.tokens)));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil((now + msUntilFull) / 1000)));
      next();
      return;
    }

    const msUntilNextToken = Math.ceil((1 - entry.tokens) / refillRatePerMs);
    const retryAfterSec = Math.max(1, Math.ceil(msUntilNextToken / 1000));
    res.setHeader('X-RateLimit-Remaining', '0');
    res.setHeader('X-RateLimit-Reset', String(Math.ceil((now + msUntilNextToken) / 1000)));
    res.setHeader('Retry-After', String(retryAfterSec));
    res.status(429).json({
      ok: false,
      error: `Rate limit exceeded for ${label}. Retry in ${retryAfterSec}s.`,
      retryAfterSec,
    });
  };
}

export interface SlidingWindowTracker {
  /** Records one event at `now`; returns true if allowed, false if rate-limited. */
  allow(now?: number): boolean;
  /** Returns whole seconds until the next event slot opens (0 if currently allowed). */
  retryAfterSec(now?: number): number;
}

/**
 * Zero-dependency per-connection sliding-window rate limiter (used for WebSocket frames).
 */
export function createSlidingWindowTracker(windowMs: number, max: number): SlidingWindowTracker {
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new Error(`Invalid sliding window duration: ${String(windowMs)}`);
  }
  if (!Number.isFinite(max) || max <= 0) {
    throw new Error(`Invalid sliding window max: ${String(max)}`);
  }

  const timestamps: number[] = [];

  const prune = (now: number): void => {
    const cutoff = now - windowMs;
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }
  };

  return {
    allow(now = Date.now()): boolean {
      prune(now);
      if (timestamps.length >= max) {
        return false;
      }
      timestamps.push(now);
      return true;
    },
    retryAfterSec(now = Date.now()): number {
      prune(now);
      if (timestamps.length < max) return 0;
      const waitMs = Math.max(1, timestamps[0] + windowMs - now);
      return Math.max(1, Math.ceil(waitMs / 1000));
    },
  };
}
