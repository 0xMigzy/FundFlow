import { address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import collateralJson from "./__fixtures__/phoenix-collateral-assets.json";
import effCloseJson from "./__fixtures__/hedge/efficient-close.json";
import jupBuildJson from "./__fixtures__/hedge/jupiter-build-jup-max64.json";
import jitoUsdc16Json from "./__fixtures__/hedge/jupiter-build-jitosol-usdc-max16.json";
import solUsdcJson from "./__fixtures__/hedge/jupiter-build-sol-usdc.json";
import solUsdc16Json from "./__fixtures__/hedge/jupiter-build-sol-usdc-max16.json";
import lutJson from "./__fixtures__/hedge/phoenix-lut-addresses.json";
import closeIxsJson from "./__fixtures__/hedge/phoenix-close-ixs-sol.json";
import closeSim from "./__fixtures__/hedge/simulation-close-ok.json";
import partialFillSim from "./__fixtures__/hedge/simulation-hedge-partial-fill.json";
import { buildHedgeClose, type CloseDeps } from "./hedge-close";
import type { HedgeOpen } from "./hedge-records";
import { computeUnitPriceOf, HEDGE_TARGET_BYTES, instructionFromJson, parseJupiterBuild } from "./hedge-tx";
import { buyPriceLimitUsd, closeWithdrawUsd, formatUnits, networkFeeLamports, usdToUnits } from "./math";
import { parseCollateralAssets } from "./phoenix-collateral";

// Recorded 9 Dec 2026 against the first live hedge (simulated only): Jupiter
// /build for 0.161500645 SOL → USDC, the Phoenix SDK's reduce-only buy of
// 0.16 SOL plus withdrawal, and the simulation of the assembled close. Those
// Jupiter routes (maxAccounts 32) make transactions over HEDGE_TARGET_BYTES;
// Jupiter's one-pool routes for the same swaps at maxAccounts 16 (recorded 11
// Dec 2026, *-max16.json) fit.
const WALLET = address("7PXmmaceXiFZXvW5uEE1Wxj3U1oA6sTZR1DWPTCnJN97");
const TABLE = address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu");
const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MARK = closeIxsJson.markPrice;

const hedge: HedgeOpen = {
  signature: "2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U",
  wallet: WALLET,
  symbol: "SOL",
  margin: "usdc",
  spotMint: SOL_MINT,
  spotDecimals: 9,
  spotUnits: "161500645",
  spotCostUnits: "10000000",
  marginUnits: "10000000",
  shortSize: "0.16",
  shortEntryUsd: 61.95,
  feesUsd: 0.00394,
  networkFeeLamports: 7_558,
  openedAt: 1_796_825_849,
  stakeRate: null,
};
// Recorded 10 Dec 2026 (simulated only, as a bundle right after efficient-open.json's
// open): the efficient hedge's buy-back, JitoSOL withdrawal, Jupiter JitoSOL → USDC and USDC withdrawal.
const JITOSOL = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const ASSETS = parseCollateralAssets(collateralJson);
const EFF_MARK = 59.97;
const LST_UNITS = BigInt(effCloseJson.phoenix.input.marginUnits);
const efficientHedge: HedgeOpen = {
  ...hedge,
  signature: "EFFICIENT",
  margin: "JitoSOL",
  spotMint: JITOSOL,
  spotUnits: LST_UNITS.toString(),
  marginUnits: "2000000",
  shortSize: "0.17",
  shortEntryUsd: 59.98,
  stakeRate: 1.3159689360249807,
};


type Calls = { jupiter: Parameters<CloseDeps["jupiterBuild"]>[0][]; phoenix: unknown[]; efficient: unknown[]; simulated: number };

function deps(overrides: Partial<CloseDeps> = {}): { deps: CloseDeps; calls: Calls } {
  const calls: Calls = { jupiter: [], phoenix: [], efficient: [], simulated: 0 };
  return {
    calls,
    deps: {
      lookupTable: async () => ({ address: TABLE, addresses: lutJson.addresses.map((a) => address(a)) }),
      openHedges: async () => [hedge],
      position: async () => ({ size: 0.16, entryUsd: 61.95, fundingUsd: 0.002 }),
      market: async () => ({ markPriceUsd: MARK, lotDecimals: 2, takerFeeRate: 0.00035 }),
      // The wallet after the open: 0.2246 SOL, the spot leg's SOL among it.
      balances: async () => ({ lamports: 224_603_960, spotUnits: BigInt(224_603_960) }),
      jupiterBuild: async (input) => {
        calls.jupiter.push(input);
        if (input.inputMint === JITOSOL) return input.maxAccounts > 16 ? effCloseJson.jupiter : jitoUsdc16Json;
        return input.maxAccounts > 16 ? solUsdcJson : solUsdc16Json;
      },
      dexLabel: async () => null,
      phoenixCloseInstructions: async (input) => {
        calls.phoenix.push(input);
        return closeIxsJson.instructions.map(instructionFromJson);
      },
      collateralAssets: async () => ASSETS,
      traderCollateral: async () => ({ units: LST_UNITS }),
      phoenixEfficientCloseInstructions: async (input) => {
        calls.efficient.push(input);
        return { before: effCloseJson.phoenix.before.map(instructionFromJson), after: effCloseJson.phoenix.after.map(instructionFromJson) };
      },
      missingAccounts: async () => [],
      simulate: async () => {
        calls.simulated++;
        return closeSim;
      },
      now: () => 1_796_830_000_000,
      ...overrides,
    },
  };
}

const request = { wallet: WALLET, symbol: "SOL" };
const steps = (input: object) => [32, 24, 16].map((maxAccounts) => ({ ...input, maxAccounts, excludeDexes: [] }));
/** Lamports a close with `route` needs besides the SOL it sells: the fee at the full compute limit and the wallet's minimum. */
const lamportsNeeded = (route: unknown) =>
  networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: computeUnitPriceOf(parseJupiterBuild(route)), computeUnitLimit: 1_400_000 }) + 890_880;

describe("buildHedgeClose", () => {
  it("sells the spot leg, buys back the short reduce-only and withdraws the hedge's margin, in one transaction", async () => {
    const { deps: d, calls } = deps();
    const result = await buildHedgeClose(request, d);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(calls.jupiter).toEqual(steps({ inputMint: SOL_MINT, outputMint: USDC_MINT, amountUnits: BigInt(161_500_645), taker: WALLET }));
    const limit = buyPriceLimitUsd(MARK, 100);
    const withdraw = usdToUnits(
      closeWithdrawUsd({ marginUsd: 10, entryUsd: 61.95, exitLimitUsd: limit, size: 0.16, fundingUsd: 0.002, takerFeeRate: 0.00035 }),
      6
    );
    expect(calls.phoenix).toEqual([{ authority: WALLET, symbol: "SOL", baseUnits: "0.16", priceLimitUsd: limit, withdrawUnits: withdraw }]);
    expect(result.quote).toEqual({
      symbol: "SOL",
      margin: "usdc",
      spot: { unitsIn: "161500645", decimals: 9, usdcOut: solUsdc16Json.outAmount, minUsdcOut: solUsdc16Json.otherAmountThreshold },
      short: { baseUnits: "0.16", markPriceUsd: MARK, priceLimitUsd: limit },
      withdrawUnits: withdraw.toString(),
      networkFeeLamports: expect.any(Number),
      // 287,752 simulated × 1.5
      computeUnitLimit: 431_628,
      bytes: expect.any(Number),
      accounts: expect.any(Number),
    });
    expect(result.quote.bytes).toBeLessThanOrEqual(HEDGE_TARGET_BYTES);
    expect(result.quotedAt).toBe(1_796_830_000_000);
  });

  it("only buys back the hedges' share when the Phoenix short is bigger", async () => {
    const { deps: d, calls } = deps({ position: async () => ({ size: 0.5, entryUsd: 61.95, fundingUsd: 0.01 }) });
    await buildHedgeClose(request, d);
    expect(calls.phoenix).toMatchObject([{ baseUnits: "0.16" }]);
  });

  it("says when there's nothing to close", async () => {
    expect(await buildHedgeClose(request, deps({ openHedges: async () => [] }).deps)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "There's no open SOL hedge to close.",
    });
  });

  it("says when Phoenix has no short to buy back", async () => {
    expect(await buildHedgeClose(request, deps({ position: async () => null }).deps)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "Phoenix shows no SOL short in this wallet, so there's nothing to buy back.",
    });
  });

  it("sells only the SOL left after the fees and the wallet's minimum when some was spent", async () => {
    const { deps: d, calls } = deps({ balances: async () => ({ lamports: 100_000_000, spotUnits: BigInt(100_000_000) }) });
    const result = await buildHedgeClose(request, d);
    // First quoted at the 100,000,000 held, then again at what's left after the transaction's own lamports.
    const sold = BigInt(100_000_000 - lamportsNeeded(solUsdc16Json));
    expect(calls.jupiter.map((c) => c.amountUnits)).toEqual([...Array(3).fill(100_000_000n), ...Array(3).fill(sold)]);
    expect(result).toMatchObject({ ok: true, quote: { spot: { unitsIn: sold.toString() } } });
  });

  it("refuses only when the SOL can't cover the transaction itself", async () => {
    const result = await buildHedgeClose(request, deps({ balances: async () => ({ lamports: 500_000, spotUnits: BigInt(500_000) }) }).deps);
    const short = BigInt(lamportsNeeded(solUsdc16Json) + 1 - 500_000);
    expect(result).toEqual({
      ok: false,
      kind: "funds",
      message: `You need ${formatUnits(short, 9)} more SOL to pay the network fee and keep your wallet's minimum balance.`,
    });
  });

  it("sells only what the wallet holds of a spot token that isn't SOL", async () => {
    const nvda = { ...hedge, symbol: "NVDA", spotMint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", spotDecimals: 8, spotUnits: "772481000" };
    const { deps: d, calls } = deps({ openHedges: async () => [nvda], balances: async () => ({ lamports: 224_603_960, spotUnits: BigInt(700_000_000) }) });
    const result = await buildHedgeClose({ wallet: WALLET, symbol: "NVDA" }, d);
    expect(calls.jupiter).toMatchObject(Array(3).fill({ inputMint: nvda.spotMint, amountUnits: BigInt(700_000_000) }));
    expect(result).toMatchObject({ ok: true, quote: { spot: { unitsIn: "700000000" } } });
  });

  it("refuses when the wallet holds none of a spot token that isn't SOL", async () => {
    const nvda = { ...hedge, symbol: "NVDA", spotMint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", spotDecimals: 8, spotUnits: "772481000" };
    const { deps: d, calls } = deps({ openHedges: async () => [nvda], balances: async () => ({ lamports: 224_603_960, spotUnits: BigInt(0) }) });
    expect(await buildHedgeClose({ wallet: WALLET, symbol: "NVDA" }, d)).toEqual({ ok: false, kind: "funds", message: "This wallet holds no NVDA to sell." });
    expect(calls.jupiter).toEqual([]);
  });

  it("gives the plain reason when no route fits, without simulating", async () => {
    const { deps: d, calls } = deps({ jupiterBuild: async () => jupBuildJson });
    expect(await buildHedgeClose(request, d)).toMatchObject({ ok: false, kind: "tooLarge" });
    expect(calls.simulated).toBe(0);
  });

  it("stops at a failed simulation, all or nothing", async () => {
    const result = await buildHedgeClose(request, deps({ simulate: async () => partialFillSim }).deps);
    expect(result).toMatchObject({ ok: false, kind: "simulation" });
  });

  it("says the position changed when Phoenix refuses the reduce-only buy-back", async () => {
    const built = await buildHedgeClose(request, deps().deps);
    if (!built.ok) throw new Error(built.message);
    const buyBack = built.legs.indexOf("short");
    const result = await buildHedgeClose(request, deps({ simulate: async () => ({ err: { InstructionError: [buyBack, { Custom: 0x600c }] }, logs: [], unitsConsumed: 0 }) }).deps);
    expect(result).toEqual({
      ok: false,
      kind: "simulation",
      reason: "positionChanged",
      message: "Position changed on Phoenix. The buy-back no longer matches your short.",
    });
  });
});

describe("buildHedgeClose, efficient hedge", () => {
  const efficient = (overrides: Partial<CloseDeps> = {}) =>
    deps({
      openHedges: async () => [efficientHedge],
      position: async () => ({ size: 0.17, entryUsd: 59.98, fundingUsd: 0.001 }),
      market: async () => ({ markPriceUsd: EFF_MARK, lotDecimals: 2, takerFeeRate: 0.00035 }),
      balances: async () => ({ lamports: 50_000_000, spotUnits: BigInt(0) }),
      simulate: async () => ({ ...effCloseJson.simulation, loadedAccountsDataSize: null }),
      ...overrides,
    });

  it("buys back, withdraws the JitoSOL from Phoenix, sells it on Jupiter and withdraws the USDC, in one transaction", async () => {
    const { deps: d, calls } = efficient();
    const result = await buildHedgeClose(request, d);
    if (!result.ok) throw new Error(result.message);

    expect(calls.jupiter).toEqual(steps({ inputMint: JITOSOL, outputMint: USDC_MINT, amountUnits: LST_UNITS, taker: WALLET }));
    const limit = buyPriceLimitUsd(EFF_MARK, 100);
    // The $2 top-up and the short's result at the worst fill allowed.
    const withdraw = usdToUnits(
      closeWithdrawUsd({ marginUsd: 2, entryUsd: 59.98, exitLimitUsd: limit, size: 0.17, fundingUsd: 0.001, takerFeeRate: 0.00035 }),
      6
    );
    expect(calls.efficient).toEqual([
      { authority: WALLET, symbol: "SOL", baseUnits: "0.17", priceLimitUsd: limit, mint: JITOSOL, marginUnits: LST_UNITS, withdrawUnits: withdraw },
    ]);
    expect(calls.phoenix).toEqual([]);
    expect(result.quote).toEqual({
      symbol: "SOL",
      margin: "JitoSOL",
      spot: { unitsIn: LST_UNITS.toString(), decimals: 9, usdcOut: jitoUsdc16Json.outAmount, minUsdcOut: jitoUsdc16Json.otherAmountThreshold },
      short: { baseUnits: "0.17", markPriceUsd: EFF_MARK, priceLimitUsd: limit },
      withdrawUnits: withdraw.toString(),
      networkFeeLamports: expect.any(Number),
      computeUnitLimit: Math.ceil(effCloseJson.simulation.unitsConsumed * 1.5),
      bytes: expect.any(Number),
      accounts: expect.any(Number),
    });
    expect(result.quote.bytes).toBeLessThanOrEqual(HEDGE_TARGET_BYTES);
    // Buy back and JitoSOL withdrawal (with its token account) run before the swap, the USDC withdrawal after.
    expect(result.legs.slice(0, 6)).toEqual(["compute", "compute", "compute", "short", "spot", "short"]);
    expect(result.legs.at(-1)).toBe("short");
  });

  it("withdraws only what Phoenix still holds when that's less than the hedge deposited", async () => {
    const { deps: d, calls } = efficient({ traderCollateral: async () => ({ units: LST_UNITS - BigInt(1_000) }) });
    const result = await buildHedgeClose(request, d);
    expect(calls.efficient).toMatchObject([{ marginUnits: LST_UNITS - BigInt(1_000) }]);
    expect(calls.jupiter).toMatchObject(Array(3).fill({ amountUnits: LST_UNITS - BigInt(1_000) }));
    expect(result).toMatchObject({ ok: true, quote: { spot: { unitsIn: (LST_UNITS - BigInt(1_000)).toString() } } });
  });

  it("refuses while JitoSOL's price feed on Phoenix is stale: Phoenix won't release it", async () => {
    const stale = ASSETS.map((a) => (a.symbol === "JitoSOL" ? { ...a, oracle: { priceUsd: 78.655, stale: true } } : a));
    const { deps: d, calls } = efficient({ collateralAssets: async () => stale });
    expect(await buildHedgeClose(request, d)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "JitoSOL's price feed on Phoenix is stale; try again in a few minutes.",
    });
    expect(calls.jupiter).toEqual([]);
  });

  it("needs only SOL from the wallet: fees and the JitoSOL account it withdraws to", async () => {
    const { deps: d } = efficient({ balances: async () => ({ lamports: 0, spotUnits: BigInt(0) }), missingAccounts: async (a) => a });
    const result = await buildHedgeClose(request, d);
    expect(result).toMatchObject({ ok: false, kind: "funds", message: expect.stringMatching(/^You need [\d.]+ more SOL\.$/) });
  });
});
