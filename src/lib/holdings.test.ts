import { describe, expect, it } from "vitest";

import type { WalletBalance } from "./coingecko";
import type { MarginOption } from "./hedge-row";
import { holdingsWithHedges, MAX_HOLDINGS, NOT_HEDGEABLE, WRAPPED_SOL_MINT, type HedgeableRow } from "./holdings";
import { heldHedgeReturnOnCapital } from "./math";
import type { MarginAsset } from "./phoenix-collateral";

const JITOSOL = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const CBBTC = "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij";
const NVDAX = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";

function asset(symbol: string, mint: string | null, perpSymbol: string, discountBps = 2_000): MarginAsset {
  return {
    symbol,
    mint,
    decimals: 9,
    isActive: true,
    perpSymbol,
    discountBps,
    maxPerTraderUnits: BigInt(0),
    maxGlobalUnits: BigInt(0),
    currGlobalUnits: BigInt(0),
    oracle: null,
  };
}

const registry = [asset("SOL", null, "SOL"), asset("JitoSOL", JITOSOL, "SOL"), asset("cbBTC", CBBTC, "BTC")];

function option(margin: string, kind: MarginOption["kind"], stakingYield: number | null, buildable: boolean): MarginOption {
  return {
    margin,
    mint: margin === "JitoSOL" ? JITOSOL : WRAPPED_SOL_MINT,
    decimals: 9,
    discountBps: 2_000,
    globalHeadroomUnits: "0",
    exchangeRate: null,
    stakingYield,
    peg: null,
    exitLiquidityUsd: null,
    kind,
    perpSymbol: "SOL",
    native: margin === "SOL",
    buildable,
    spotCostBps: null,
  };
}

function row(symbol: string, kind: "coin" | "rwa", marginOptions: MarginOption[] = []): HedgeableRow {
  return {
    key: `phoenix|${symbol}`,
    symbol,
    asset: { key: `${kind}:${symbol}`, kind, symbol, name: symbol, image: "" },
    hourlyRate: 0.00001,
    // Phoenix's 3.5 bps taker twice plus a 0.02% spread
    perpFeesBps: 9,
    marginOptions,
  };
}

const rows = [row("SOL", "coin", [option("JitoSOL", "staked", 0.07, true), option("SOL", "efficient", null, false)]), row("NVDA", "rwa")];
const xstocks = [{ id: "nvidia-xstock", symbol: "nvdax" }];

function balance(symbol: string, mint: string, valueUsd: number | null, extra: Partial<WalletBalance> = {}): WalletBalance {
  return {
    mint,
    native: false,
    symbol,
    name: symbol,
    decimals: 9,
    coinId: null,
    amount: 10,
    units: "10000000000",
    priceUsd: null,
    valueUsd,
    reserveUsd: 5_000_000,
    ...extra,
  };
}

const base = { registry, rows, xstocks, images: {}, holdDays: 7, xstockBuildable: false, scales: {}, nowSeconds: 0 };

describe("holdingsWithHedges", () => {
  it("offers a staked hedge on JitoSOL: its own haircut, staking and the SOL perp's funding", () => {
    const [h] = holdingsWithHedges({ ...base, balances: [balance("JitoSOL", JITOSOL, 1_000)] });
    expect(h.hedge).toMatchObject({
      kind: "staked",
      text: "Staked hedge · use as margin, short SOL-PERP",
      margin: "JitoSOL",
      rowKey: "phoenix|SOL",
      buildable: true,
    });
    expect(h.hedge?.usdcUsd).toBeCloseTo(200, 9);
    expect(h.hedge?.capitalUsd).toBeCloseTo(1_200, 9);
    expect(h.hedge?.returnOnCapital).toBeCloseTo(
      heldHedgeReturnOnCapital({ holdingUsd: 1_000, hourlyRate: 0.00001, stakingYield: 0.07, feesBps: 9, discountBps: 2_000, holdDays: 7 })!,
      12
    );
  });

  it("matches native SOL to the registry entry without a mint and hands the hedge wrapped SOL's mint", () => {
    const [h] = holdingsWithHedges({
      ...base,
      balances: [balance("SOL", "11111111111111111111111111111111", 500, { native: true })],
    });
    expect(h.mint).toBe(WRAPPED_SOL_MINT);
    expect(h.hedge).toMatchObject({ kind: "efficient", text: "Efficient hedge · use as margin, short SOL-PERP", margin: "SOL", buildable: false });
  });

  it("keeps xStocks and shorts the stock's market with USDC margin worth the holding", () => {
    const [h] = holdingsWithHedges({
      ...base,
      xstockBuildable: true,
      balances: [balance("NVDAx", NVDAX, 2_000, { coinId: "nvidia-xstock", decimals: 8, units: "4776563832578" })],
      scales: { [NVDAX]: { multiplier: 1, newMultiplier: 1.0028200945446666, newMultiplierEffectiveAt: 0 } },
    });
    expect(h.hedge).toMatchObject({
      kind: "standard",
      text: "Standard hedge · keep your shares, short NVDA-PERP with USDC margin",
      margin: "USDC",
      usdcUsd: 2_000,
      capitalUsd: 2_000,
      buildable: true,
    });
    // Shares, not CoinGecko's unscaled balance.
    expect(h.amount).toBeCloseTo(47_900.34194184, 6);
    expect(h.units).toBe("4776563832578");
  });

  it("says why a margin token isn't hedgeable when its perp doesn't pay shorts", () => {
    const [h] = holdingsWithHedges({ ...base, balances: [balance("cbBTC", CBBTC, 300)] });
    expect(h.hedge).toBeNull();
    expect(h.reason).toBe(`${NOT_HEDGEABLE} right now: BTC-PERP doesn't pay shorts`);
  });

  it("marks anything else not hedgeable, drops dust and unpriced tokens, and lists hedgeable holdings first", () => {
    const list = holdingsWithHedges({
      ...base,
      balances: [
        balance("BONK", "bonk", 5_000),
        balance("DUST", "dust", 0.5),
        balance("SPAM", "spam", null),
        balance("JitoSOL", JITOSOL, 100),
      ],
    });
    expect(list.map((h) => h.symbol)).toEqual(["JitoSOL", "BONK"]);
    expect(list[1]).toMatchObject({ hedge: null, reason: NOT_HEDGEABLE });
  });

  it(`lists at most ${MAX_HOLDINGS} holdings`, () => {
    const balances = Array.from({ length: MAX_HOLDINGS + 5 }, (_, i) => balance(`T${i}`, `mint${i}`, 10 + i));
    expect(holdingsWithHedges({ ...base, balances })).toHaveLength(MAX_HOLDINGS);
  });
});
