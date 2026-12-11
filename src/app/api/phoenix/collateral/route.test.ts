import { beforeEach, describe, expect, it, vi } from "vitest";

const idleMarginUnits = vi.fn();
const getDb = vi.fn();
const limiter = vi.fn();
vi.mock("@/lib/db", () => ({ getDb }));
vi.mock("@/lib/hedge-deps", () => ({ serverHedgeDeps: () => ({ idleMarginUnits }) }));
vi.mock("@/lib/route-rate-limit", () => ({ routeRateLimiter: () => limiter }));

const { GET } = await import("./route");

const WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const get = (query: string) => GET(new Request(`https://fundflow.test/api/phoenix/collateral${query}`));

describe("GET /api/phoenix/collateral", () => {
  beforeEach(() => {
    idleMarginUnits.mockReset();
    getDb.mockReset().mockReturnValue({});
    limiter.mockReset().mockResolvedValue({ allowed: true });
  });

  it("rejects a missing or malformed wallet", async () => {
    expect((await get("")).status).toBe(400);
    expect((await get("?wallet=not-a-wallet")).status).toBe(400);
    expect(idleMarginUnits).not.toHaveBeenCalled();
  });

  it("gives the idle USDC in dollars, null when Phoenix doesn't report it", async () => {
    idleMarginUnits.mockResolvedValue(19_607_154n);
    expect(await (await get(`?wallet=${WALLET}`)).json()).toEqual({ idleMarginUsd: 19.607154 });
    idleMarginUnits.mockResolvedValue(null);
    expect(await (await get(`?wallet=${WALLET}`)).json()).toEqual({ idleMarginUsd: null });
  });

  it("needs FundFlow's records to know what open hedges reserve", async () => {
    getDb.mockReturnValue(null);
    expect((await get(`?wallet=${WALLET}`)).status).toBe(503);
  });

  it("is rate limited", async () => {
    limiter.mockResolvedValue({ allowed: false, retryAfterSeconds: 5 });
    expect((await get(`?wallet=${WALLET}`)).status).toBe(429);
  });
});
