import { beforeEach, describe, expect, it, vi } from "vitest";

const getFundingHistory = vi.fn();
const limiter = vi.fn();
vi.mock("@/lib/market-data", () => ({ getFundingHistory }));
vi.mock("@/lib/route-rate-limit", () => ({ routeRateLimiter: () => limiter }));

const { GET } = await import("./route");

const get = (query: string) => GET(new Request(`https://fundflow.test/api/funding-history${query}`));

describe("GET /api/funding-history", () => {
  beforeEach(() => {
    getFundingHistory.mockReset();
    limiter.mockReset().mockResolvedValue({ allowed: true });
  });

  it("rejects a missing symbol without loading anything", async () => {
    const res = await get("");
    expect(res.status).toBe(400);
    expect(getFundingHistory).not.toHaveBeenCalled();
  });

  it("rejects a symbol FundFlow doesn't list on Phoenix", async () => {
    getFundingHistory.mockResolvedValue(null);
    expect((await get("?symbol=NOPE")).status).toBe(400);
    expect(getFundingHistory).toHaveBeenCalledWith("NOPE");
  });

  it("answers with the market's history", async () => {
    const body = { symbol: "SOL", days: [], averageApr: null, positiveShare: null, daysWithData: 0, from: "2026-11-12", to: "2026-12-11" };
    getFundingHistory.mockResolvedValue(body);
    const res = await get("?symbol=SOL");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(body);
  });

  it("is rate limited", async () => {
    limiter.mockResolvedValue({ allowed: false, retryAfterSeconds: 12 });
    const res = await get("?symbol=SOL");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("12");
    expect(getFundingHistory).not.toHaveBeenCalled();
  });

  it("says Phoenix is unavailable when it fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getFundingHistory.mockRejectedValue(new Error("phoenix history returned 500"));
    expect((await get("?symbol=SOL")).status).toBe(502);
  });
});
