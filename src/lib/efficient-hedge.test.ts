import { address, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import collateralJson from "./__fixtures__/phoenix-collateral-assets.json";
import openJson from "./__fixtures__/hedge/efficient-open.json";
import route16Json from "./__fixtures__/hedge/jupiter-build-usdc-jitosol-max16.json";
import lutJson from "./__fixtures__/hedge/phoenix-lut-addresses.json";
import partialFillSim from "./__fixtures__/hedge/simulation-hedge-partial-fill.json";
import { buildEfficientHedge, withoutUnusedTokenAccounts, type EfficientHedgeDeps } from "./efficient-hedge";
import { QUOTE_TTL_MS } from "./hedge";
import { computeUnitPriceOf, HEDGE_TARGET_BYTES, instructionFromJson, parseJupiterBuild } from "./hedge-tx";
import {
  formatUnits,
  liquidationPriceUsd,
  lstShortBaseUnits,
  networkFeeLamports,
  sellPriceLimitUsd,
  takerFeeUsd,
  usdcOnlyLiquidationPriceUsd,
} from "./math";
import { parseCollateralAssets, type MarginAsset } from "./phoenix-collateral";

// Recorded 10 Dec 2026 (simulated only, /tmp/ff-efficient/stepb): a $10 JitoSOL
// hedge on SOL for wallet 7PXm…JN97, which held no JitoSOL on Phoenix yet. Its
// two-pool Jupiter route (maxAccounts 32) makes a 1,214-byte transaction, over
// HEDGE_TARGET_BYTES; Jupiter's one-pool route for the same swap at maxAccounts
// 16 (recorded 11 Dec 2026, jupiter-build-usdc-jitosol-max16.json) fits.
const WALLET = address(openJson.wallet);
const TABLE = address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu");
const JITOSOL = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const CUSTODY = address(openJson.sink.destination);
// Jupiter adds a creation of the wallet's own JitoSOL account that its route never uses.
const UNUSED_ATA = openJson.jupiter.setupInstructions[0].accounts[1].pubkey;
const NOW = 1_796_900_000_000;
const ASSETS = parseCollateralAssets(collateralJson);
const MARK = openJson.market.markPriceUsd;

const withJitoSol = (change: Partial<MarginAsset>) => ASSETS.map((a) => (a.symbol === "JitoSOL" ? { ...a, ...change } : a));

type Calls = { jupiter: unknown[]; phoenix: unknown[]; sink: unknown[]; simulated: number; tables: number; liquidity: string[] };

function deps(overrides: Partial<EfficientHedgeDeps> = {}): { deps: EfficientHedgeDeps; calls: Calls } {
  const calls: Calls = { jupiter: [], phoenix: [], sink: [], simulated: 0, tables: 0, liquidity: [] };
  return {
    calls,
    deps: {
      enabled: true,
      lookupTable: async () => {
        calls.tables++;
        return { address: TABLE, addresses: lutJson.addresses.map((a) => address(a)) };
      },
      traderActivated: async () => true,
      collateralAssets: async () => ASSETS,
      stakePoolRate: async () => openJson.stakePoolRate,
      traderCollateral: async () => ({ units: 0n, maxUnits: null, hasEntry: false }),
      market: async () => openJson.market,
      balances: async () => ({ lamports: 1_000_000_000, usdcUnits: 100_000_000n }),
      depositSink: async (input) => {
        calls.sink.push(input);
        return { destination: CUSTODY, before: openJson.sink.before.map(instructionFromJson), after: openJson.sink.after.map(instructionFromJson) };
      },
      jupiterBuild: async (input) => {
        calls.jupiter.push(input);
        return input.maxAccounts > 16 ? openJson.jupiter : route16Json;
      },
      dexLabel: async () => null,
      phoenixInstructions: async (input) => {
        calls.phoenix.push(input);
        return openJson.short.instructions.map(instructionFromJson);
      },
      missingAccounts: async () => [],
      simulate: async () => {
        calls.simulated++;
        return openJson.simulation;
      },
      // 0.01%/h pays well past the fees; $5M of exit liquidity takes up to $50,000.
      fundingRate: async () => 0.0001,
      exitLiquidityUsd: async (mint) => {
        calls.liquidity.push(mint);
        return 5_000_000;
      },
      now: () => NOW,
      ...overrides,
    },
  };
}

const request = { wallet: WALLET, symbol: "SOL", amountUsd: 10, margin: "JitoSOL", leverage: 1 };
const lstOut = Number(route16Json.outAmount) / 1e9;

describe("buildEfficientHedge", () => {
  it("swaps USDC into Phoenix custody, credits it, tops up the haircut and shorts the JitoSOL's SOL, in one simulated transaction", async () => {
    const { deps: d, calls } = deps();
    const result = await buildEfficientHedge(request, d);
    if (!result.ok) throw new Error(result.message);

    // First JitoSOL on Phoenix: ReallocTrader makes room for its entry.
    expect(calls.sink).toEqual([{ authority: WALLET, mint: JITOSOL, realloc: true }]);
    // The 32- and 24-account routes leave no room for the wallet's checks; 16 does.
    expect(calls.jupiter).toEqual(
      [32, 24, 16].map((maxAccounts) => ({
        inputMint: USDC,
        outputMint: JITOSOL,
        amountUnits: 10_000_000n,
        taker: WALLET,
        maxAccounts,
        excludeDexes: [],
        destinationTokenAccount: CUSTODY,
      }))
    );
    // 0.1314 JitoSOL × 1.31597 SOL = 0.173 SOL: the nearest 0.01 lot is 0.17. The top-up is 20% of $10.
    const baseUnits = lstShortBaseUnits(lstOut, openJson.stakePoolRate, 2);
    expect(baseUnits).toBe("0.17");
    const priceLimitUsd = sellPriceLimitUsd(MARK, 100);
    // The short is sized from each route tried: 32, 24 and 16 accounts.
    expect(calls.phoenix).toEqual(Array(3).fill({ authority: WALLET, symbol: "SOL", baseUnits, priceLimitUsd, depositUnits: 2_000_000n }));

    expect(result.quote).toEqual({
      symbol: "SOL",
      amountUsd: 10,
      spot: {
        usdcIn: "10000000",
        tokensOut: route16Json.outAmount,
        minTokensOut: route16Json.otherAmountThreshold,
        decimals: 9,
        priceImpactPct: expect.any(Number),
      },
      short: { baseUnits: "0.17", lotSize: "0.01", markPriceUsd: MARK, priceLimitUsd },
      usdcUnits: "12000000",
      networkFeeLamports: expect.any(Number),
      // 336,349 simulated × 1.5
      computeUnitLimit: 504_524,
      bytes: expect.any(Number),
      accounts: expect.any(Number),
      efficient: {
        margin: "JitoSOL",
        marginMint: JITOSOL,
        marginUnits: route16Json.outAmount,
        marginMinUnits: route16Json.otherAmountThreshold,
        marginDecimals: 9,
        exchangeRate: openJson.stakePoolRate,
        discountBps: 2000,
        topUpUsdcUnits: "2000000",
        capitalUsd: 12,
        // SOL: 25× in its first tier, maintenance half of initial: 2%.
        staleLiquidationPriceUsd: usdcOnlyLiquidationPriceUsd({
          collateralUsd: 2 - takerFeeUsd(0.17, MARK, openJson.market.takerFeeRate),
          shortUnits: 0.17,
          entryPriceUsd: MARK,
          maintenanceFraction: 0.02,
        }),
      },
      leverage: 1,
      // JitoSOL's 20% haircut: 1 ÷ 0.8.
      maxLeverage: 1.25,
      // (1 + the 20% top-up) ÷ (20% haircut + 2% maintenance): the JitoSOL rises with SOL.
      liquidationPriceUsd: liquidationPriceUsd({ margin: { discountBps: 2000, exchangeRate: openJson.stakePoolRate }, entryPriceUsd: MARK, leverage: 1, maintenanceFraction: 0.02 }),
      liquidationRise: expect.closeTo(1.2 / 0.22 - 1, 9),
    });
    expect(result.expiresAt).toBe(NOW + QUOTE_TTL_MS);
    expect(result.quotedAt).toBe(NOW);
    expect(result.quote.bytes).toBeLessThanOrEqual(HEDGE_TARGET_BYTES);

    // Realloc and the custody account before the swap; SyncSpot, top-up and short after it.
    expect(result.legs.slice(0, 5)).toEqual(["compute", "compute", "compute", "short", "spot"]);
    expect(result.legs.slice(-1)).toEqual(["short"]);
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(result.transaction));
    const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (message.version !== 0) throw new Error("expected a v0 transaction");
    expect(message.instructions).toHaveLength(result.legs.length);
  });

  it("drops the wallet's own token account Jupiter creates but its route never uses", () => {
    const accountsCreated = (json: unknown) => parseJupiterBuild(json).raw.setupInstructions.map((ix) => ix.accounts[1]?.pubkey);
    expect(accountsCreated(openJson.jupiter)).toContain(UNUSED_ATA);
    expect(accountsCreated(withoutUnusedTokenAccounts(openJson.jupiter))).not.toContain(UNUSED_ATA);
    // The 16-account route swaps through that account, so it stays.
    expect(accountsCreated(withoutUnusedTokenAccounts(route16Json))).toContain(UNUSED_ATA);
  });

  it("refuses rather than build a transaction without room for the wallet's checks", async () => {
    const { deps: d, calls } = deps({
      jupiterBuild: async (input) => {
        calls.jupiter.push(input);
        return openJson.jupiter;
      },
    });
    expect(await buildEfficientHedge(request, d)).toEqual({
      ok: false,
      kind: "tooLarge",
      message: "No swap route leaves room in one transaction for your wallet's safety checks (1,214 of 1,100 bytes).",
    });
    expect(calls.jupiter).toMatchObject([{ maxAccounts: 32 }, { maxAccounts: 24 }, { maxAccounts: 16 }, { maxAccounts: 12 }]);
    expect(calls.simulated).toBe(0);
  });

  it("tops up nothing at the token's maximum leverage, 1 ÷ (1 − discount)", async () => {
    const { deps: d, calls } = deps();
    const result = await buildEfficientHedge({ ...request, leverage: 1.25 }, d);
    if (!result.ok) throw new Error(result.message);
    expect(calls.phoenix.at(-1)).toMatchObject({ depositUnits: 0n });
    expect(result.quote.usdcUnits).toBe("10000000");
    expect(result.quote.efficient).toMatchObject({ topUpUsdcUnits: "0", capitalUsd: 10 });
    expect(result.quote.liquidationRise).toBeCloseTo(1 / 0.22 - 1, 9);
  });

  it("refuses leverage above the token's maximum and points to the Standard hedge", async () => {
    const { deps: d, calls } = deps();
    expect(await buildEfficientHedge({ ...request, leverage: 2 }, d)).toEqual({
      ok: false,
      kind: "leverage",
      message: "The Efficient hedge already uses about $1,000–1,200 per $1,000. Higher leverage only works on the Standard hedge.",
    });
    expect(calls.jupiter).toEqual([]);
  });

  it("reads the token's live discount: a higher haircut allows more leverage", async () => {
    const assets = withJitoSol({ discountBps: 3500 });
    const result = await buildEfficientHedge({ ...request, leverage: 1.5 }, deps({ collateralAssets: async () => assets }).deps);
    if (!result.ok) throw new Error(result.message);
    // 10 ÷ 1.5 − 10 × 0.65 = $0.1667
    expect(result.quote.efficient?.topUpUsdcUnits).toBe("166666");
    expect(result.quote.maxLeverage).toBeCloseTo(1 / 0.65, 12);
  });

  it("skips ReallocTrader once the trader account has an entry for the token", async () => {
    const { deps: d, calls } = deps({ traderCollateral: async () => ({ units: 5_000_000_000n, maxUnits: 650_000_000_000n, hasEntry: true }) });
    expect((await buildEfficientHedge(request, d)).ok).toBe(true);
    expect(calls.sink).toEqual([{ authority: WALLET, mint: JITOSOL, realloc: false }]);
  });

  it("refuses a deposit past the wallet's per-trader cap instead of letting Phoenix leave it uncounted", async () => {
    const { deps: d, calls } = deps({ traderCollateral: async () => ({ units: 649_900_000_000n, maxUnits: 650_000_000_000n, hasEntry: true }) });
    expect(await buildEfficientHedge(request, d)).toEqual({
      ok: false,
      kind: "cap",
      message: "This would put 0.1269 JitoSOL on Phoenix; its per-trader cap leaves room for 0.10.",
    });
    expect(calls.phoenix).toEqual([]);
    expect(calls.simulated).toBe(0);
  });

  it("uses the registry's per-trader cap when Phoenix reports none for the wallet", async () => {
    const result = await buildEfficientHedge(request, deps({ traderCollateral: async () => ({ units: 649_950_000_000n, maxUnits: null, hasEntry: true }) }).deps);
    expect(result).toMatchObject({ ok: false, kind: "cap", message: expect.stringContaining("leaves room for 0.05") });
  });

  it("refuses a deposit past Phoenix's overall cap", async () => {
    const assets = withJitoSol({ currGlobalUnits: 16_000_000_000_000n - 20_000_000n });
    expect(await buildEfficientHedge(request, deps({ collateralAssets: async () => assets }).deps)).toEqual({
      ok: false,
      kind: "cap",
      message: "This would put 0.1269 JitoSOL on Phoenix; Phoenix's overall cap leaves room for 0.02.",
    });
  });

  it("refuses while the token's price feed on Phoenix is stale, before quoting", async () => {
    const assets = withJitoSol({ oracle: { priceUsd: 78.655, stale: true } });
    const { deps: d, calls } = deps({ collateralAssets: async () => assets });
    expect(await buildEfficientHedge(request, d)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "JitoSOL's price feed on Phoenix is stale; try again in a few minutes.",
    });
    expect(calls.jupiter).toEqual([]);
  });

  it("refuses a token Phoenix has switched off as margin", async () => {
    const assets = withJitoSol({ isActive: false });
    expect(await buildEfficientHedge(request, deps({ collateralAssets: async () => assets }).deps)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "JitoSOL isn't active as Phoenix margin right now.",
    });
  });

  it("refuses a token that doesn't hedge this market", async () => {
    expect(await buildEfficientHedge({ ...request, symbol: "ETH" }, deps().deps)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "JitoSOL can't be margin for a ETH short.",
    });
  });

  it("refuses everything while the flag is off, and tokens not switched on yet", async () => {
    const off = deps({ enabled: false });
    expect(await buildEfficientHedge(request, off.deps)).toEqual({ ok: false, kind: "unavailable", message: "Efficient hedges aren't switched on yet." });
    expect(off.calls.tables).toBe(0);
    expect(await buildEfficientHedge({ ...request, margin: "hSOL" }, deps().deps)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "FundFlow doesn't hedge with hSOL as margin yet.",
    });
  });

  it("asks for the swap plus the top-up in USDC", async () => {
    const result = await buildEfficientHedge(request, deps({ balances: async () => ({ lamports: 1_000_000_000, usdcUnits: 5_000_000n }) }).deps);
    expect(result).toEqual({ ok: false, kind: "funds", message: "You need 7 more USDC." });
  });

  it("counts the custody account's rent and ReallocTrader's in the SOL needed", async () => {
    const { deps: d, calls } = deps({ balances: async () => ({ lamports: 0, usdcUnits: 100_000_000n }), missingAccounts: async (a) => a });
    const fee = networkFeeLamports({
      signatures: 1,
      computeUnitPriceMicroLamports: computeUnitPriceOf(parseJupiterBuild(route16Json)),
      computeUnitLimit: 1_400_000,
    });
    // Three new token accounts (custody, the wallet's Phoenix USDC one for the top-up, and the wallet's JitoSOL
    // one this route swaps through) + 40 bytes of trader account + the wallet's minimum.
    const need = BigInt(fee + 3 * 2_039_280 + 278_400 + 890_880);
    expect(await buildEfficientHedge(request, d)).toEqual({ ok: false, kind: "funds", message: `You need ${formatUnits(need, 9)} more SOL.` });
    expect(calls.simulated).toBe(0);
  });

  it("stops at a failed simulation, all or nothing", async () => {
    const result = await buildEfficientHedge(request, deps({ simulate: async () => partialFillSim }).deps);
    expect(result).toMatchObject({ ok: false, kind: "simulation" });
  });

  it("sends a wallet Phoenix hasn't activated to Phoenix first", async () => {
    expect(await buildEfficientHedge(request, deps({ traderActivated: async () => false }).deps)).toEqual({
      ok: false,
      kind: "notActivated",
      message: "Activate on Phoenix first.",
    });
  });
});

describe("buildEfficientHedge's re-checks before building", () => {
  it("checks the margin token's exit liquidity (what is sold to close) and refuses a size over its limit", async () => {
    const { deps: d, calls } = deps({
      exitLiquidityUsd: async (mint) => {
        calls.liquidity.push(mint);
        return 500;
      },
    });
    expect(await buildEfficientHedge(request, d)).toEqual({
      ok: false,
      kind: "exitLiquidity",
      message: "$10 is more than 1% of the $500 in JitoSOL's top Solana pools, so selling it later could move the price. Enter $5 or less.",
    });
    expect(calls.liquidity).toEqual([JITOSOL]);
    expect(calls.jupiter).toEqual([]);
  });

  it("refuses when funding no longer pays shorts, staking or not", async () => {
    expect(await buildEfficientHedge(request, deps({ fundingRate: async () => -0.00002 }).deps)).toMatchObject({ ok: false, kind: "fundingChanged" });
  });

  it("builds when funding pays shorts but takes longer than the example hold to earn back the fees", async () => {
    expect((await buildEfficientHedge(request, deps({ fundingRate: async () => 0.000002 }).deps)).ok).toBe(true);
  });
});
