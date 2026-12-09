import { address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import jupBuildJson from "./__fixtures__/hedge/jupiter-build-jup-max64.json";
import solUsdcJson from "./__fixtures__/hedge/jupiter-build-sol-usdc.json";
import lutJson from "./__fixtures__/hedge/phoenix-lut-addresses.json";
import closeIxsJson from "./__fixtures__/hedge/phoenix-close-ixs-sol.json";
import closeSim from "./__fixtures__/hedge/simulation-close-ok.json";
import partialFillSim from "./__fixtures__/hedge/simulation-hedge-partial-fill.json";
import { buildHedgeClose, type CloseDeps } from "./hedge-close";
import type { HedgeOpen } from "./hedge-records";
import { computeUnitPriceOf, instructionFromJson, parseJupiterBuild } from "./hedge-tx";
import { buyPriceLimitUsd, closeWithdrawUsd, formatUnits, networkFeeLamports, usdToUnits } from "./math";

// Recorded 9 Dec 2026 against the first live hedge (simulated only): Jupiter
// /build for 0.161500645 SOL → USDC, the Phoenix SDK's reduce-only buy of
// 0.16 SOL plus withdrawal, and the simulation of the assembled close.
const WALLET = address("7PXmmaceXiFZXvW5uEE1Wxj3U1oA6sTZR1DWPTCnJN97");
const TABLE = address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu");
const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MARK = closeIxsJson.markPrice;

const hedge: HedgeOpen = {
  signature: "2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U",
  wallet: WALLET,
  symbol: "SOL",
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
};

type Calls = { jupiter: unknown[]; phoenix: unknown[]; simulated: number };

function deps(overrides: Partial<CloseDeps> = {}): { deps: CloseDeps; calls: Calls } {
  const calls: Calls = { jupiter: [], phoenix: [], simulated: 0 };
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
        return solUsdcJson;
      },
      phoenixCloseInstructions: async (input) => {
        calls.phoenix.push(input);
        return closeIxsJson.instructions.map(instructionFromJson);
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

describe("buildHedgeClose", () => {
  it("sells the spot leg, buys back the short reduce-only and withdraws the hedge's margin, in one transaction", async () => {
    const { deps: d, calls } = deps();
    const result = await buildHedgeClose(request, d);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(calls.jupiter).toEqual([
      { inputMint: SOL_MINT, outputMint: USDC_MINT, amountUnits: BigInt(161_500_645), taker: WALLET, maxAccounts: 32 },
    ]);
    const limit = buyPriceLimitUsd(MARK, 100);
    const withdraw = usdToUnits(
      closeWithdrawUsd({ marginUsd: 10, entryUsd: 61.95, exitLimitUsd: limit, size: 0.16, fundingUsd: 0.002, takerFeeRate: 0.00035 }),
      6
    );
    expect(calls.phoenix).toEqual([{ authority: WALLET, symbol: "SOL", baseUnits: "0.16", priceLimitUsd: limit, withdrawUnits: withdraw }]);
    expect(result.quote).toEqual({
      symbol: "SOL",
      spot: { unitsIn: "161500645", decimals: 9, usdcOut: solUsdcJson.outAmount, minUsdcOut: solUsdcJson.otherAmountThreshold },
      short: { baseUnits: "0.16", markPriceUsd: MARK, priceLimitUsd: limit },
      withdrawUnits: withdraw.toString(),
      networkFeeLamports: expect.any(Number),
      // 287,752 simulated × 1.5
      computeUnitLimit: 431_628,
      bytes: expect.any(Number),
      accounts: expect.any(Number),
    });
    expect(result.quote.bytes).toBeLessThanOrEqual(1_232);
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

  it("reports the exact SOL shortfall when the spot SOL was spent", async () => {
    const result = await buildHedgeClose(request, deps({ balances: async () => ({ lamports: 100_000_000, spotUnits: BigInt(100_000_000) }) }).deps);
    // spot 161,500,645 + fee at 1.4M compute + the wallet's 890,880 minimum − 100,000,000 held
    const fee = networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: computeUnitPriceOf(parseJupiterBuild(solUsdcJson)), computeUnitLimit: 1_400_000 });
    const short = BigInt(161_500_645 + fee + 890_880 - 100_000_000);
    expect(result).toEqual({ ok: false, kind: "funds", message: `You need ${formatUnits(short, 9)} more SOL.` });
  });

  it("reports a token shortfall for a spot leg that isn't SOL", async () => {
    const nvda = { ...hedge, symbol: "NVDA", spotMint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", spotDecimals: 8, spotUnits: "772481000" };
    const result = await buildHedgeClose(
      { wallet: WALLET, symbol: "NVDA" },
      deps({ openHedges: async () => [nvda], balances: async () => ({ lamports: 224_603_960, spotUnits: BigInt(700_000_000) }) }).deps
    );
    expect(result).toEqual({ ok: false, kind: "funds", message: "You need 0.72481 more NVDA." });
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
});
