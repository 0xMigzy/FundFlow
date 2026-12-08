import { createClient, type Client } from "@libsql/client";
import { beforeEach, describe, expect, it } from "vitest";

import { clientKey, createMemoryRateLimiter, createTursoRateLimiter, type RateLimiter } from "./rate-limit";

const LIMIT = { limit: 3, windowSeconds: 60 };
const T0 = 1_800_000_000_000; // a window boundary: divisible by 60,000 ms

function behavesLikeAFixedWindowLimiter(make: () => RateLimiter) {
  it("allows up to the limit in a window, then refuses until it ends", async () => {
    const limiter = make();
    for (let i = 0; i < 3; i++) expect((await limiter.hit("a", T0 + i * 1000)).allowed).toBe(true);
    expect(await limiter.hit("a", T0 + 20_000)).toEqual({ allowed: false, retryAfterSeconds: 40 });
    expect((await limiter.hit("a", T0 + 60_000)).allowed).toBe(true);
  });

  it("counts every call in a batch", async () => {
    const limiter = make();
    expect((await limiter.hit("a", T0, 3)).allowed).toBe(true);
    expect((await limiter.hit("a", T0, 1)).allowed).toBe(false);
  });

  it("keeps clients apart", async () => {
    const limiter = make();
    await limiter.hit("a", T0, 3);
    expect((await limiter.hit("b", T0)).allowed).toBe(true);
  });
}

describe("memory rate limiter", () => {
  behavesLikeAFixedWindowLimiter(() => createMemoryRateLimiter(LIMIT));
});

describe("Turso rate limiter", () => {
  let db: Client;
  beforeEach(() => {
    db = createClient({ url: ":memory:" });
  });

  behavesLikeAFixedWindowLimiter(() => createTursoRateLimiter(db, LIMIT));

  it("shares counts between serverless instances", async () => {
    await createTursoRateLimiter(db, LIMIT).hit("a", T0, 3);
    expect((await createTursoRateLimiter(db, LIMIT).hit("a", T0)).allowed).toBe(false);
  });

  it("drops windows that have ended", async () => {
    const limiter = createTursoRateLimiter(db, LIMIT);
    await limiter.hit("a", T0);
    await limiter.hit("b", T0 + 120_000);
    const rows = await db.execute("SELECT window_start FROM rpc_rate_limits");
    expect(rows.rows.map((r) => Number(r.window_start))).toEqual([(T0 + 120_000) / 1000]);
  });
});

describe("clientKey", () => {
  const key = (headers: Record<string, string>) => clientKey(new Headers(headers));

  it("uses the client IP Vercel reports, hashed", () => {
    expect(key({ "x-real-ip": "203.0.113.7" })).toBe(key({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }));
    expect(key({ "x-real-ip": "203.0.113.7" })).not.toContain("203.0.113.7");
    expect(key({ "x-real-ip": "203.0.113.7" })).not.toBe(key({ "x-real-ip": "203.0.113.8" }));
  });

  it("groups requests without an IP together", () => {
    expect(key({})).toBe(key({}));
  });
});
