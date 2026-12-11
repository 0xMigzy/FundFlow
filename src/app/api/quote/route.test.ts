import { beforeEach, describe, expect, it, vi } from "vitest";

const getSpotBuyQuote = vi.fn();
const limiter = vi.fn();
vi.mock("@/lib/market-data", () => ({ getSpotBuyQuote }));
vi.mock("@/lib/route-rate-limit", () => ({ routeRateLimiter: () => limiter }));

const { GET } = await import("./route");

const get = (query: string) => GET(new Request(`https://fundflow.test/api/quote${query}`));

describe("GET /api/quote", () => {
  beforeEach(() => {
    getSpotBuyQuote.mockReset();
    limiter.mockReset().mockResolvedValue({ allowed: true });
  });

  it.each(["", "?amountUsd=abc", "?amountUsd=0", "?amountUsd=-5", "?amountUsd=1000001", "?amountUsd=Infinity"])(
    "rejects a missing or out-of-range amount (%s)",
    async (query) => {
      expect((await get(`?symbol=SOL${query ? `&${query.slice(1)}` : ""}`)).status).toBe(400);
      expect(getSpotBuyQuote).not.toHaveBeenCalled();
    }
  );

  it("rejects a missing symbol, or one without a listed Phoenix market and spot token", async () => {
    expect((await get("?amountUsd=1000")).status).toBe(400);
    getSpotBuyQuote.mockResolvedValue(null);
    expect((await get("?symbol=NOPE&amountUsd=1000")).status).toBe(400);
  });

  it("quotes whole dollars", async () => {
    const body = { priceImpactPct: 0.0006, tokensOut: "17777640227", decimals: 9, quotedAt: 1797000000000 };
    getSpotBuyQuote.mockResolvedValue(body);
    const res = await get("?symbol=SOL&amountUsd=999.6");
    expect(res.status).toBe(200);
    expect(getSpotBuyQuote).toHaveBeenCalledWith("SOL", 1000);
    expect(await res.json()).toEqual(body);
  });

  it("is rate limited", async () => {
    limiter.mockResolvedValue({ allowed: false, retryAfterSeconds: 30 });
    expect((await get("?symbol=SOL&amountUsd=1000")).status).toBe(429);
    expect(getSpotBuyQuote).not.toHaveBeenCalled();
  });

  it("says Jupiter is unavailable when it fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getSpotBuyQuote.mockRejectedValue(new Error("Jupiter /order returned 503"));
    expect((await get("?symbol=SOL&amountUsd=1000")).status).toBe(502);
  });
});
