/**
 * Lightweight, zero-dependency sliding-window rate limiter for HTTP & Telegram users.
 */
export class SlidingWindowLimiter {
  constructor({ windowMs = 60_000, max = 60 } = {}) {
    this.windowMs = windowMs;
    this.max = max;
    this.hits = new Map();
    this.lastPrune = Date.now();
  }

  prune(now) {
    if (now - this.lastPrune < this.windowMs) return;
    this.lastPrune = now;
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of this.hits.entries()) {
      const valid = timestamps.filter((t) => t > cutoff);
      if (valid.length === 0) {
        this.hits.delete(key);
      } else {
        this.hits.set(key, valid);
      }
    }
  }

  check(key) {
    const now = Date.now();
    this.prune(now);

    const k = String(key || 'anon');
    const cutoff = now - this.windowMs;
    const prev = this.hits.get(k) || [];
    const recent = prev.filter((t) => t > cutoff);

    if (recent.length >= this.max) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(k, recent);
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    recent.push(now);
    this.hits.set(k, recent);
    return {
      allowed: true,
      remaining: Math.max(0, this.max - recent.length),
      retryAfterSec: 0,
    };
  }
}

export function createHttpRateLimiter({ windowMs = 60_000, max = 120, keyPrefix = 'http' } = {}) {
  const limiter = new SlidingWindowLimiter({ windowMs, max });

  return (req, res, next) => {
    const clientKey = `${keyPrefix}:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
    const result = limiter.check(clientKey);

    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      return res.status(429).json({
        error: `Quá nhiều yêu cầu. Vui lòng thử lại sau ${result.retryAfterSec} giây.`,
        code: 'rate_limited',
      });
    }

    next();
  };
}
