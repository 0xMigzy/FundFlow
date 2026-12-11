import { describe, expect, it } from "vitest";

import assets from "./__fixtures__/phoenix-collateral-assets.json";
import { parseCollateralAssets } from "./phoenix-collateral";

// GET /v1/collateral/assets, recorded 10 Dec 2026 at slot 479,797,628.
describe("parseCollateralAssets", () => {
  const registry = parseCollateralAssets(assets);
  const bySymbol = Object.fromEntries(registry.map((a) => [a.symbol, a]));

  it("lists every spot margin token, USDC (settlement) excluded", () => {
    expect(registry.map((a) => a.symbol).sort()).toEqual(["JitoSOL", "SOL", "cbBTC", "hSOL", "wETH", "wHYPE"]);
  });

  it("reads JitoSOL's haircut, caps and standalone oracle, and maps it to the SOL perp", () => {
    expect(bySymbol.JitoSOL).toMatchObject({
      mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
      decimals: 9,
      isActive: true,
      perpSymbol: "SOL",
      discountBps: 2000,
      maxPerTraderUnits: BigInt(650_000_000_000),
      maxGlobalUnits: BigInt(16_000_000_000_000),
      currGlobalUnits: BigInt(409_003_212_394),
      oracle: { priceUsd: 78.655, stale: false },
    });
  });

  it("takes the registry's perp for wrapped tokens and leaves native SOL without a mint", () => {
    expect(bySymbol.cbBTC.perpSymbol).toBe("BTC");
    expect(bySymbol.wHYPE).toMatchObject({ perpSymbol: "HYPE", discountBps: 3500, oracle: null });
    expect(bySymbol.SOL).toMatchObject({ mint: null, perpSymbol: "SOL" });
  });

  it("marks an oracle stale past its threshold", () => {
    const stale = structuredClone(assets) as { slot: string };
    stale.slot = String(BigInt(stale.slot) + BigInt(10_000));
    expect(parseCollateralAssets(stale).find((a) => a.symbol === "JitoSOL")?.oracle?.stale).toBe(true);
  });
});
