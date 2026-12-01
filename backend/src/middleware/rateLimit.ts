import { Request, RequestHandler } from 'express';
import { ApiError } from './errorHandler.js';

export interface RateLimitOptions {
  /** Max requests per window per client. */
  limit: number;
  windowMs?: number;
  /** Injected in tests. */
  now?: () => number;
  /** What is being limited, for the error message ("Too many chat messages…"). */
  what?: string;
  /** Bucket key for a request (default: client IP). */
  keyBy?: (req: Request) => string;
}

/** Per logged-in user when there is one (rotating IPs doesn't help), else per IP. */
export const byUserOrIp = (req: Request) => (req.user ? `user:${req.user.id}` : `ip:${req.ip ?? 'unknown'}`);

/**
 * Fixed-window, in-memory rate limiter keyed by client IP.
 *
 * Protects the Groq free-tier quota from one user (or a script) spamming /api/chat.
 * In-memory is fine for a single instance; several instances would need a shared store (Redis).
 */
export function createRateLimiter({ limit, windowMs = 60_000, now = Date.now, what = 'requests', keyBy }: RateLimitOptions): RequestHandler {
  const hits = new Map<string, { count: number; windowStart: number }>();

  return (req, res, next) => {
    const t = now();
    const key = keyBy ? keyBy(req) : (req.ip ?? 'unknown');
    let entry = hits.get(key);
    if (!entry || t - entry.windowStart >= windowMs) {
      entry = { count: 0, windowStart: t };
      hits.set(key, entry);
    }
    entry.count++;

    // Keep memory bounded: drop expired windows once the map grows.
    if (hits.size > 1000) {
      for (const [k, v] of hits) if (t - v.windowStart >= windowMs) hits.delete(k);
    }

    if (entry.count > limit) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.windowStart + windowMs - t) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return next(
        new ApiError(429, 'RATE_LIMITED', `Too many ${what}. Please wait ${retryAfterSec} seconds and try again.`)
      );
    }
    next();
  };
}
