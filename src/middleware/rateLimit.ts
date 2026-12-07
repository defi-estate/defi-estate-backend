import { Elysia } from 'elysia';
import type { ApiError } from '../shared';

export interface RateLimitOptions {
  limitPerMinute?: number;
  /** Honour X-Forwarded-For. Enable only behind a proxy that overwrites it. */
  trustProxy?: boolean;
  now?: () => number;
}

const WINDOW_MS = 60_000;
const EXEMPT_PATHS = new Set(['/health', '/ready']);
/** Above this many tracked clients, expired windows are swept on the next request. */
const SWEEP_THRESHOLD = 10_000;

/** Fixed-window, per-IP limiter kept in process memory. */
export function rateLimit({
  limitPerMinute = 120,
  trustProxy = false,
  now = Date.now,
}: RateLimitOptions = {}) {
  const windows = new Map<string, { count: number; start: number }>();

  return new Elysia({ name: 'rate-limit', seed: { limitPerMinute, trustProxy } }).onRequest(
    ({ request, server, set }): ApiError | undefined => {
      if (EXEMPT_PATHS.has(new URL(request.url).pathname)) return;

      const forwarded = trustProxy
        ? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
        : undefined;
      const client = forwarded || server?.requestIP(request)?.address || 'unknown';
      const at = now();

      if (windows.size > SWEEP_THRESHOLD) {
        for (const [key, entry] of windows) {
          if (at - entry.start >= WINDOW_MS) windows.delete(key);
        }
      }

      let entry = windows.get(client);
      if (!entry || at - entry.start >= WINDOW_MS) {
        entry = { count: 0, start: at };
        windows.set(client, entry);
      }
      entry.count += 1;

      const resetSeconds = Math.max(0, Math.ceil((entry.start + WINDOW_MS - at) / 1000));
      set.headers['x-ratelimit-limit'] = String(limitPerMinute);
      set.headers['x-ratelimit-remaining'] = String(Math.max(0, limitPerMinute - entry.count));
      set.headers['x-ratelimit-reset'] = String(resetSeconds);

      if (entry.count > limitPerMinute) {
        set.status = 429;
        set.headers['retry-after'] = String(resetSeconds);
        return {
          success: false,
          error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later' },
        };
      }
    },
  );
}
