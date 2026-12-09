import "server-only";

import { getDb } from "@/lib/db";
import {
  clientKey,
  createMemoryRateLimiter,
  createTursoRateLimiter,
  type RateLimit,
  type RateLimiter,
  type RateLimitResult,
} from "@/lib/rate-limit";

/**
 * A route's per-client limiter: Turso when configured (shared across instances),
 * memory otherwise and as the fallback when Turso can't be reached. `scope`
 * keeps each route's counts apart in the shared table.
 */
export function routeRateLimiter(limit: RateLimit, scope: string) {
  const memory = createMemoryRateLimiter(limit);
  let turso: RateLimiter | null | undefined;
  return async (headers: Headers, cost = 1): Promise<RateLimitResult> => {
    const key = `${scope}:${clientKey(headers)}`;
    if (turso === undefined) {
      const db = getDb();
      turso = db ? createTursoRateLimiter(db, limit) : null;
    }
    if (turso) {
      try {
        return await turso.hit(key, Date.now(), cost);
      } catch (error) {
        console.error(`Rate limit (${scope}): store unavailable, using memory:`, error);
      }
    }
    return memory.hit(key, Date.now(), cost);
  };
}
