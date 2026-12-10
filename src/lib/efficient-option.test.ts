import { describe, expect, it } from "vitest";

import registryJson from "./__fixtures__/phoenix-collateral-assets.json";
import { toMarkets } from "./discover-model";
import {
  compareHedges,
  defaultMarginOption,
  efficientOption,
  marginExitThin,
  marginKind,
  marginOption,
  marginOptionsFor,
  marginQuoteKey,
  marginTargets,
  stakingYieldFromHistory,
  storedSpotCostBps,
} from "./efficient-option";
import type { MarginOption } from "./hedge-row";
import { parseCollateralAssets, type MarginAsset } from "./phoenix-collateral";

const DAY = 86_400_000;
const jitoSol: MarginAsset = {
  symbol: "JitoSOL",
  mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
  decimals: 9,
  isActive: true,
  perpSymbol: "SOL",
  discountBps: 2000,
  maxPerTraderUnits: BigInt(650e9),
  maxGlobalUnits: BigInt(16_000e9),
  currGlobalUnits: BigInt(409e9),
  oracle: { priceUsd: 78.655, stale: false },
};

describe("efficientOption", () => {
  it("reads haircut and global headroom live, and flags a peg over 0.5%", () => {
    const option = efficientOption(jitoSol, { exchangeRate: 1.315969, stakingYield: 0.06, tokenUsd: 78.63, underlyingUsd: 59.81, exitLiquidityUsd: 40_000_000 });
    expect(option).toMatchObject({ margin: "JitoSOL", discountBps: 2000, globalHeadroomUnits: "15591000000000", stakingYield: 0.06 });
    // 78.63 ÷ (59.81 × 1.315969) − 1 = −0.10%.
    expect(option?.peg).toEqual({ gap: expect.closeTo(-0.001, 3), flagged: false });
    const off = efficientOption(jitoSol, { exchangeRate: 1.315969, stakingYield: 0.06, tokenUsd: 78, underlyingUsd: 59.81, exitLiquidityUsd: null });
    expect(off?.peg?.flagged).toBe(true);
  });

  it("offers nothing for an inactive token or native SOL", () => {
    const none = { exchangeRate: null, stakingYield: null, tokenUsd: null, underlyingUsd: null, exitLiquidityUsd: null };
    expect(efficientOption({ ...jitoSol, isActive: false }, none)).toBeNull();
    expect(efficientOption({ ...jitoSol, mint: null }, none)).toBeNull();
  });
});

describe("defaultMarginOption", () => {
  it("picks the margin token with the higher 30-day staking yield", () => {
    const none = { exchangeRate: 1.3, tokenUsd: null, underlyingUsd: null, exitLiquidityUsd: null };
    const jito = efficientOption(jitoSol, { ...none, stakingYield: 0.061 })!;
    const hsol = efficientOption({ ...jitoSol, symbol: "hSOL", mint: "he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A" }, { ...none, stakingYield: 0.068 })!;
    expect(defaultMarginOption([jito, hsol])?.margin).toBe("hSOL");
    expect(defaultMarginOption([jito])?.margin).toBe("JitoSOL");
    expect(defaultMarginOption([])).toBeNull();
  });
});

describe("stakingYieldFromHistory", () => {
  it("annualises the token's price ratio to SOL from the first day to the last", () => {
    // 1.3100 → 1.3159 over 30 days.
    const sol: [number, number][] = [[0, 100], [30 * DAY, 60]];
    const lst: [number, number][] = [[0, 131], [30 * DAY, 78.954]];
    expect(stakingYieldFromHistory(lst, sol)).toBeCloseTo((1.3159 / 1.31 - 1) * (365 / 30), 9);
    expect(stakingYieldFromHistory(lst.slice(0, 1), sol)).toBeNull();
  });
});

describe("marginExitThin", () => {
  it("uses the spot check's limits: under $250k, or over 1% of the pools", () => {
    expect(marginExitThin(240_000, 100)).toBe(true);
    expect(marginExitThin(40_000_000, 1_000)).toBe(false);
    expect(marginExitThin(400_000, 5_000)).toBe(true);
  });
});

describe("compareHedges", () => {
  it("puts standard and efficient side by side on capital, staking, fees and return on capital", () => {
    // $1,000 at 0.006%/h for 7 days = $10.08 of funding; 43 bps = $4.30 of fees; 6% staking = $1.15.
    const { standard, efficient } = compareHedges({
      amountUsd: 1_000,
      hourlyRate: 0.00006,
      feesBps: 43,
      holdDays: 7,
      option: { discountBps: 2000, stakingYield: 0.06 },
    });
    expect(standard).toEqual({ capitalUsd: 2_000, fundingUsd: expect.closeTo(10.08, 9), stakingUsd: 0, feesUsd: expect.closeTo(4.3, 9), returnOnCapital: expect.closeTo(((10.08 - 4.3) / 2_000) * (365 / 7), 9) });
    const staking = (1_000 * 0.06 * 7) / 365;
    expect(efficient).toEqual({
      capitalUsd: 1_200,
      fundingUsd: expect.closeTo(10.08, 9),
      stakingUsd: expect.closeTo(staking, 9),
      feesUsd: expect.closeTo(4.3, 9),
      returnOnCapital: expect.closeTo(((10.08 + staking - 4.3) / 1_200) * (365 / 7), 9),
    });
  });

  it("earns no staking on a token that doesn't stake", () => {
    const { efficient } = compareHedges({ amountUsd: 10, hourlyRate: 0.00006, feesBps: 43, holdDays: 7, option: { discountBps: 2000, stakingYield: null } });
    expect(efficient.stakingUsd).toBe(0);
    expect(efficient.capitalUsd).toBe(12);
  });
});

describe("marginKind", () => {
  it("is staked for a token with a stake pool, efficient for any other token, standard for USDC", () => {
    expect(marginKind("JitoSOL")).toBe("staked");
    expect(marginKind("hSOL")).toBe("staked");
    expect(marginKind("SOL")).toBe("efficient");
    expect(marginKind("cbBTC")).toBe("efficient");
    expect(marginKind("usdc")).toBe("standard");
  });
});

describe("marginOption", () => {
  // Phoenix's registry on 10 Dec 2026 (GET /v1/collateral/assets).
  const registry = Object.fromEntries(parseCollateralAssets(registryJson).map((a) => [a.symbol, a]));
  const WSOL = "So11111111111111111111111111111111111111112";
  const inputs = { exchangeRate: null, stakingYield: null, tokenUsd: null, underlyingUsd: null, exitLiquidityUsd: null, nativeMint: null, spotCostBps: null, buildable: false };

  it("makes native SOL an efficient option on wrapped SOL's mint, with no peg to check", () => {
    const sol = marginOption(registry.SOL, { ...inputs, nativeMint: WSOL, tokenUsd: 60, underlyingUsd: 60, exitLiquidityUsd: 90_000_000, spotCostBps: 1.2 });
    expect(sol).toMatchObject({
      margin: "SOL",
      mint: WSOL,
      native: true,
      kind: "efficient",
      perpSymbol: "SOL",
      discountBps: 2000,
      // 50,000 SOL cap − 7,700.538158536 used.
      globalHeadroomUnits: "42299461841464",
      peg: null,
      spotCostBps: 1.2,
      buildable: false,
    });
    expect(marginOption(registry.SOL, inputs)).toBeNull();
  });

  it("checks a wrapped token's peg against its coin, 1:1", () => {
    const btc = marginOption(registry.cbBTC, { ...inputs, tokenUsd: 89_100, underlyingUsd: 90_000, buildable: true });
    expect(btc).toMatchObject({ kind: "efficient", perpSymbol: "BTC", native: false, exchangeRate: null, buildable: true });
    // 89,100 ÷ 90,000 − 1 = −1%: over the 0.5% limit.
    expect(btc?.peg).toEqual({ gap: expect.closeTo(-0.01, 12), flagged: true });
  });

  it("checks a liquid staking token's peg only with its stake pool's rate", () => {
    const priced = { ...inputs, stakingYield: 0.068, tokenUsd: 72, underlyingUsd: 60 };
    const hsol = marginOption(registry.hSOL, { ...priced, exchangeRate: 1.2003 });
    expect(hsol).toMatchObject({ kind: "staked", perpSymbol: "SOL", stakingYield: 0.068 });
    expect(hsol?.peg?.gap).toBeCloseTo(72 / (60 * 1.2003) - 1, 12);
    // Without the rate a $72 hSOL against $60 SOL would read 20% off its peg.
    expect(marginOption(registry.hSOL, priced)?.peg).toBeNull();
  });
});

describe("marginOptionsFor", () => {
  const registry = parseCollateralAssets(registryJson);
  const options = registry.flatMap((a) => {
    const o = marginOption(a, {
      exchangeRate: null,
      stakingYield: a.symbol === "JitoSOL" ? 0.061 : a.symbol === "hSOL" ? 0.068 : null,
      tokenUsd: null,
      underlyingUsd: null,
      exitLiquidityUsd: null,
      nativeMint: "So11111111111111111111111111111111111111112",
      spotCostBps: null,
      buildable: false,
    });
    return o ? [o] : [];
  });
  const symbols = (list: MarginOption[]) => list.map((o) => o.margin);

  it("lists a perp's margin tokens, the higher staking yield first, then registry order", () => {
    expect(symbols(options)).toEqual(["SOL", "cbBTC", "hSOL", "wETH", "wHYPE", "JitoSOL"]);
    expect(symbols(marginOptionsFor(options, "SOL"))).toEqual(["hSOL", "SOL", "JitoSOL"]);
    expect(symbols(marginOptionsFor(options, "btc"))).toEqual(["cbBTC"]);
    expect(marginOptionsFor(options, "JUP")).toEqual([]);
  });
});

describe("margin token quotes", () => {
  const registry = parseCollateralAssets(registryJson);
  const ticker = (symbol: string, coinId: string, priceUsd: number) => ({
    venueId: "phoenix",
    symbol,
    indexId: symbol,
    coinId,
    rwaId: null,
    fundingRatePercent: 0.001,
    spreadPercent: null,
    priceUsd,
    fundingIntervalHours: 1,
    takerFeeBps: 3.5,
    openInterestUsd: 5_000_000,
    volume24hUsd: 5_000_000,
  });
  const coin = (symbol: string) => ({ symbol, name: symbol, image: `https://img/${symbol}.png` });
  // CoinGecko's Phoenix tickers list SOL and BTC; ETH and HYPE aren't there.
  const markets = toMarkets([ticker("SOL", "solana", 60), ticker("BTC", "bitcoin", 90_000)], { solana: coin("SOL"), bitcoin: coin("BTC") }, {});
  const WSOL = "So11111111111111111111111111111111111111112";

  it("quotes each registry token on the Phoenix market it backs; native SOL as the coin's mint, wrapped SOL", () => {
    const targets = marginTargets(registry, markets, { "coin:solana": WSOL });
    expect(targets.map((t) => `${t.token.symbol}:${t.market.symbol}:${t.mint}`)).toEqual([
      `SOL:SOL:${WSOL}`,
      "cbBTC:BTC:cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
      "hSOL:SOL:he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A",
      "JitoSOL:SOL:J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
    ]);
    expect(marginQuoteKey(WSOL)).toBe(`margin:${WSOL}`);
  });

  it("uses a stored round trip for the same mint until it's 6 hours old", () => {
    const NOW = 1_800_000_000;
    const quote = { costBps: 9.5, quotedAt: NOW - 3_600, mint: WSOL, spotPriceUsd: 60, perpPriceUsd: 60, verified: true };
    expect(storedSpotCostBps(quote, WSOL, NOW)).toBe(9.5);
    expect(storedSpotCostBps({ ...quote, quotedAt: NOW - 6 * 3_600 - 1 }, WSOL, NOW)).toBeNull();
    expect(storedSpotCostBps({ ...quote, mint: "OLDmint" }, WSOL, NOW)).toBeNull();
    expect(storedSpotCostBps(undefined, WSOL, NOW)).toBeNull();
  });
});
