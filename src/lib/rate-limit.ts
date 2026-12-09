// Fixed-window rate limiting per client. Serverless instances don't share
// memory, so production counts live in Turso; memory is the local fallback.
import { createHash } from "node:crypto";
import type { Client } from "@libsql/client";

export type RateLimit = { limit: number; windowSeconds: number };
export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };
export type RateLimiter = {
  /** Records `cost` calls for `key` at `nowMs`. */
  hit(key: string, nowMs: number, cost?: number): Promise<RateLimitResult>;
};

/** JSON-RPC calls a client may make through /api/rpc per minute. */
export const RPC_RATE_LIMIT: RateLimit = { limit: 120, windowSeconds: 60 };
/** Hedge builds (each quotes Jupiter and simulates) a client may request per minute. */
export const HEDGE_RATE_LIMIT: RateLimit = { limit: 20, windowSeconds: 60 };
/** Phoenix activation checks and saved trades a client may request per minute. */
export const LOOKUP_RATE_LIMIT: RateLimit = { limit: 60, windowSeconds: 60 };

function windowOf(nowMs: number, { windowSeconds }: RateLimit) {
  const start = Math.floor(nowMs / 1000 / windowSeconds) * windowSeconds;
  return { start, retryAfterSeconds: Math.max(1, Math.ceil(start + windowSeconds - nowMs / 1000)) };
}

const verdict = (count: number, limit: RateLimit, retryAfterSeconds: number): RateLimitResult =>
  count <= limit.limit ? { allowed: true } : { allowed: false, retryAfterSeconds };

export function createMemoryRateLimiter(limit: RateLimit): RateLimiter {
  const counts = new Map<string, { start: number; count: number }>();
  return {
    async hit(key, nowMs, cost = 1) {
      const { start, retryAfterSeconds } = windowOf(nowMs, limit);
      const current = counts.get(key);
      const count = (current?.start === start ? current.count : 0) + cost;
      counts.set(key, { start, count });
      return verdict(count, limit, retryAfterSeconds);
    },
  };
}

export function createTursoRateLimiter(db: Client, limit: RateLimit): RateLimiter {
  let migrated: Promise<unknown> | undefined;
  return {
    async hit(key, nowMs, cost = 1) {
      migrated ??= db.execute(`CREATE TABLE IF NOT EXISTS rpc_rate_limits (
        key TEXT NOT NULL,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (key, window_start)
      )`);
      await migrated;
      const { start, retryAfterSeconds } = windowOf(nowMs, limit);
      const result = await db.execute({
        sql: `INSERT INTO rpc_rate_limits (key, window_start, count) VALUES (?, ?, ?)
              ON CONFLICT (key, window_start) DO UPDATE SET count = count + excluded.count
              RETURNING count`,
        args: [key, start, cost],
      });
      const count = Number(result.rows[0].count);
      // A client's first call in a window clears ended windows, so the table stays small.
      if (count === cost) {
        await db.execute({ sql: "DELETE FROM rpc_rate_limits WHERE window_start < ?", args: [start] });
      }
      return verdict(count, limit, retryAfterSeconds);
    },
  };
}

/** Rate-limit key for a request: a hash of the client IP Vercel reports (never the IP itself). */
export function clientKey(headers: Headers): string {
  const ip = headers.get("x-real-ip") ?? headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  return createHash("sha256").update(`fundflow-rpc:${ip}`).digest("base64url").slice(0, 22);
}
