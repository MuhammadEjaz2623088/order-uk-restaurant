/**
 * Hardening middleware: conservative security headers plus a small in-memory
 * rate limiter.
 *
 * No helmet / express-rate-limit dependency is used on purpose - the app ships
 * with a fixed dependency set, and these two concerns are small enough to own.
 *
 * Note on CSP: the storefront loads Tailwind from a CDN and runs inline
 * scripts, so a strict Content-Security-Policy would break it. The headers
 * below are the ones that can be set safely without touching the pages.
 */

/* ── headers ─────────────────────────────────────────────────────────── */

export const securityHeaders = (_req, res, next) => {
  /* Do not advertise the framework. */
  res.removeHeader('X-Powered-By');

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  /* The API only ever returns JSON; never let a browser cache a stale order. */
  if (res.getHeader('Content-Type')?.includes('application/json')) {
    res.setHeader('Cache-Control', 'no-store');
  }

  next();
};

/* ── rate limiting ───────────────────────────────────────────────────── */

/**
 * Fixed-window limiter keyed by client IP.
 *
 * In-process, so it protects a single instance. Behind more than one instance
 * put a shared limiter (nginx `limit_req`, or a Redis-backed store) in front.
 */
export const rateLimit = ({
  windowMs = 60_000,
  max = 120,
  keyGenerator = (req) => req.ip || req.socket?.remoteAddress || 'unknown',
  message = 'Too many requests, please slow down and try again shortly.',
} = {}) => {
  const hits = new Map();

  /* Stop the map growing without bound on a long-running process. */
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, windowMs).unref();

  const middleware = (req, res, next) => {
    /* Tests must not be throttled by their own volume of requests. */
    if (process.env.NODE_ENV === 'test') return next();

    const now = Date.now();
    const key = keyGenerator(req);
    let entry = hits.get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;

    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    res.setHeader('RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ success: false, message, retryAfter });
    }

    return next();
  };

  middleware.stop = () => clearInterval(sweep);
  return middleware;
};

/** Tight limit for credential endpoints, to blunt password guessing. */
export const authLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 20,
  message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
});

/** Generous limit for the rest of the API. */
export const apiLimiter = rateLimit({ windowMs: 60_000, max: 300 });

/** Promo codes are short and guessable, so guessing them is the whole point of
    an attacker; this endpoint gets a much smaller budget than the rest. */
export const promoLimiter = rateLimit({ windowMs: 60_000, max: 30 });

export default { securityHeaders, rateLimit, authLimiter, apiLimiter };
