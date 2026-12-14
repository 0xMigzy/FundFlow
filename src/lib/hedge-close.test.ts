import { address, type Blockhash } from "@solana/kit";
import { describe, expect, it } from "vitest";
import jupBuildJson from "./__fixtures__/hedge/jupiter-build-jup-max64.json";
import solUsdc16Json from "./__fixtures__/hedge/jupiter-build-sol-usdc-max16.json";
import lutJson from "./__fixtures__/hedge/phoenix-lut-addresses.json";
import closeIxsJson from "./__fixtures__/hedge/phoenix-close-ixs-sol.json";
import closeSim from "./__fixtures__/hedge/simulation-close-ok.json";
import type { HedgeDeps, MarketHedges, RecordedHedge } from "./hedge";
import { buildClose, buildWithdraw } from "./hedge-close";
import { computeUnitPriceOf, inspectTransaction, instructionFromJson, parseJupiterBuild } from "./hedge-tx";
import { buyPriceLimitUsd, closeWithdrawUsd, formatUnits, HEDGE_TARGET_BYTES, networkFeeLamports, usdToUnits } from "./math";

// Recorded 9–11 Dec 2026 against the first live hedge (simulated only):
// Jupiter /build for 0.161500645 SOL → USDC (maxAccounts 16, one pool), the
// Phoenix SDK's reduce-only buy of 0.16 SOL plus USDC withdrawal, and the
// simulation of a close. A close puts them in one transaction.
const WALLET = address("7PXmmaceXiFZXvW5uEE1Wxj3U1oA6sTZR1DWPTCnJN97");
const TABLE = address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu");
const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NVDA_MINT = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";
const MARK = closeIxsJson.markPrice;
const NOW = 1_796_830_000_000;
const PHOENIX_BLOCKHASH = { blockhash: "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N" as Blockhash, lastValidBlockHeight: 457_439_900n };
const BUY_BACK_AND_WITHDRAW = closeIxsJson.instructions.map(instructionFromJson);
/** The USDC withdrawal alone: what follows the buy-back. */
const WITHDRAW = BUY_BACK_AND_WITHDRAW.slice(1);

const hedge: RecordedHedge = {
  spotMint: SOL_MINT,
  spotDecimals: 9,
  spotUnits: "161500645",
  marginUnits: "10000000",
  shortSize: "0.16",
  openedAt: 1_796_825_849,
};
const nvda: RecordedHedge = { ...hedge, spotMint: NVDA_MINT, spotDecimals: 8, spotUnits: "772481000" };
const NONE: MarketHedges = { open: [], spotOnly: [], closing: [] };

type Calls = { jupiter: Parameters<HedgeDeps["jupiterBuild"]>[0][]; phoenix: unknown[]; withdraw: unknown[]; simulated: number; tokens: string[] };

function deps(overrides: Partial<HedgeDeps> = {}): { deps: HedgeDeps; calls: Calls } {
  const calls: Calls = { jupiter: [], phoenix: [], withdraw: [], simulated: 0, tokens: [] };
  return {
    calls,
    deps: {
      lookupTable: async () => ({ address: TABLE, addresses: lutJson.addresses.map((a) => address(a)) }),
      traderActivated: async () => true,
      market: async () => ({ markPriceUsd: MARK, lotDecimals: 2, takerFeeRate: 0.00035, leverageTiers: [], maintenanceBps: null }),
      // The wallet after the open: 0.2246 SOL, the spot leg's SOL among it.
      walletBalances: async () => ({ lamports: 224_603_960, usdcUnits: 0n }),
      tokenUnits: async (_, mint) => {
        calls.tokens.push(mint);
        return 0n;
      },
      spotDecimals: async () => 9,
      hedges: async () => ({ ...NONE, open: [hedge] }),
      idleMarginUnits: async () => 0n,
      position: async () => ({ size: 0.16, entryUsd: 61.95, fundingUsd: 0.002 }),
      jupiterBuild: async (input) => {
        calls.jupiter.push(input);
        return solUsdc16Json;
      },
      dexLabel: async () => null,
      phoenixShortInstructions: async () => [],
      phoenixBuyBackInstructions: async (input) => {
        calls.phoenix.push(input);
        return BUY_BACK_AND_WITHDRAW;
      },
      phoenixWithdrawInstructions: async (input) => {
        calls.withdraw.push(input);
        return WITHDRAW;
      },
      latestBlockhash: async () => PHOENIX_BLOCKHASH,
      computeUnitPrice: async () => 25_000,
      missingAccounts: async () => [],
      simulate: async () => {
        calls.simulated++;
        return closeSim;
      },
      fundingRate: async () => 0.0001,
      exitLiquidityUsd: async () => null,
      now: () => NOW,
      ...overrides,
    },
  };
}

const request = { wallet: WALLET, symbol: "SOL" };
/** Lamports a sale with `route` needs besides the SOL it sells: the fee at the full compute limit and the wallet's minimum. */
const lamportsNeeded = (route: unknown) =>
  networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: computeUnitPriceOf(parseJupiterBuild(route)), computeUnitLimit: 1_400_000 }) + 890_880;
// Jupiter's one-pool route for the sale (the fixture carries no routePlan).
const directSale = { ...solUsdc16Json, routePlan: [{ percent: 100, swapInfo: { label: "Whirlpool", inputMint: SOL_MINT, outputMint: USDC_MINT } }] };

describe("buildClose (one transaction: buy-back, withdrawal and sale)", () => {
  const holding = (key: "spotOnly" | "closing", ...rows: RecordedHedge[]) => ({ hedges: async () => ({ ...NONE, [key]: rows }) });

  it("buys the short back reduce-only, withdraws the hedge's margin and result, and sells the coin, in one transaction", async () => {
    const { deps: d, calls } = deps({ jupiterBuild: async (input) => (calls.jupiter.push(input), directSale) });
    const result = await buildClose(request, d);
    if (!result.ok) throw new Error(result.message);

    const limit = buyPriceLimitUsd(MARK, 100);
    const withdraw = usdToUnits(closeWithdrawUsd({ marginUsd: 10, entryUsd: 61.95, exitLimitUsd: limit, size: 0.16, fundingUsd: 0.002, takerFeeRate: 0.00035 }), 6);
    expect(calls.phoenix).toEqual([{ authority: WALLET, symbol: "SOL", baseUnits: "0.16", priceLimitUsd: limit, withdrawUnits: withdraw }]);
    expect(calls.jupiter).toEqual([{ inputMint: SOL_MINT, outputMint: USDC_MINT, amountUnits: 161_500_645n, taker: WALLET, maxAccounts: 32, excludeDexes: [] }]);
    expect(result.quote).toEqual({
      symbol: "SOL",
      kind: "hedge",
      mint: SOL_MINT,
      decimals: 9,
      baseUnits: "0.16",
      markPriceUsd: MARK,
      priceLimitUsd: limit,
      withdrawUnits: withdraw.toString(),
      tokensInUnits: "161500645",
      usdcOutUnits: solUsdc16Json.outAmount,
      minUsdcOutUnits: solUsdc16Json.otherAmountThreshold,
      route: "direct",
      // 0.161500645 SOL sold against the 0.16 SOL bought back.
      mismatch: expect.closeTo(0.0093790, 6),
      networkFeeLamports: expect.any(Number),
      // ⌈287,752 simulated × 1.15⌉
      computeUnitLimit: 330_915,
      unitsConsumed: 287_752,
      bytes: expect.any(Number),
      accounts: expect.any(Number),
      staticAccounts: expect.any(Number),
      lookupAccounts: expect.any(Number),
    });
    expect(result.quote.bytes).toBeLessThanOrEqual(HEDGE_TARGET_BYTES);
    // Compute budget, then Phoenix's buy-back and withdrawal, then the sale.
    const firstSpot = result.legs.indexOf("spot");
    expect(result.legs.slice(0, 3 + BUY_BACK_AND_WITHDRAW.length)).toEqual(["compute", "compute", "compute", ...BUY_BACK_AND_WITHDRAW.map(() => "short")]);
    expect(firstSpot).toBe(3 + BUY_BACK_AND_WITHDRAW.length);
    expect(result.legs.slice(firstSpot).every((leg) => leg === "spot")).toBe(true);
    expect(result.quotedAt).toBe(NOW);
    expect(inspectTransaction(result.transaction)).toMatchObject({
      signers: 1,
      computeUnitLimit: 330_915,
      computeUnitPriceMicroLamports: computeUnitPriceOf(parseJupiterBuild(solUsdc16Json)),
    });
  });

  it("only buys back the hedges' share when the Phoenix short is bigger, and never more than the short", async () => {
    const bigger = deps({ position: async () => ({ size: 0.5, entryUsd: 61.95, fundingUsd: 0.01 }) });
    expect((await buildClose(request, bigger.deps)).ok).toBe(true);
    expect(bigger.calls.phoenix).toMatchObject([{ baseUnits: "0.16" }]);
    const smaller = deps({ position: async () => ({ size: 0.1, entryUsd: 61.95, fundingUsd: 0.01 }) });
    expect((await buildClose(request, smaller.deps)).ok).toBe(true);
    expect(smaller.calls.phoenix).toMatchObject([{ baseUnits: "0.10" }]);
  });

  it("says when there's nothing to close, no short on Phoenix, or no lookup table", async () => {
    expect(await buildClose(request, deps({ hedges: async () => NONE }).deps)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "There's no open SOL hedge to close.",
    });
    expect(await buildClose(request, deps({ position: async () => null }).deps)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "Phoenix shows no SOL short in this wallet, so there's nothing to buy back. Close it on Phoenix and Jupiter directly.",
    });
    expect(await buildClose(request, deps({ lookupTable: async () => null }).deps)).toEqual({ ok: false, kind: "unavailable", message: "One-click hedges aren't set up yet." });
  });

  it("says the position changed when Phoenix refuses the reduce-only buy-back, and the price moved when the sale slips", async () => {
    // Instruction 3: the buy-back, right after the compute budget.
    const refused = await buildClose(request, deps({ simulate: async () => ({ err: { InstructionError: [3, { Custom: 0x600c }] }, logs: [], unitsConsumed: 0 }) }).deps);
    expect(refused).toEqual({
      ok: false,
      kind: "simulation",
      reason: "positionChanged",
      message: "Position changed on Phoenix. The buy-back no longer matches your short.",
    });
    const saleAt = 3 + BUY_BACK_AND_WITHDRAW.length + 1;
    const slipped = await buildClose(request, deps({ simulate: async () => ({ err: { InstructionError: [saleAt, { Custom: 6001 }] }, logs: [], unitsConsumed: 0 }) }).deps);
    expect(slipped).toMatchObject({ ok: false, kind: "simulation", reason: "priceMoved" });
  });

  it("caps the sale at what the wallet holds of a token that isn't SOL", async () => {
    const { deps: d, calls } = deps({ hedges: async () => ({ ...NONE, open: [nvda] }), tokenUnits: async () => 700_000_000n });
    const result = await buildClose({ wallet: WALLET, symbol: "NVDA" }, d);
    expect(calls.jupiter.map((c) => c.amountUnits)).toEqual(Array(4).fill(700_000_000n));
    expect(calls.jupiter[0]).toMatchObject({ inputMint: NVDA_MINT });
    expect(result).toMatchObject({ ok: true, quote: { tokensInUnits: "700000000", mint: NVDA_MINT, decimals: 8 } });
  });

  it("refuses when the wallet holds none of a token that isn't SOL", async () => {
    const { deps: d, calls } = deps({ hedges: async () => ({ ...NONE, open: [nvda] }) });
    expect(await buildClose({ wallet: WALLET, symbol: "NVDA" }, d)).toEqual({ ok: false, kind: "funds", message: "This wallet holds no NVDA to sell." });
    expect(calls.tokens).toEqual([NVDA_MINT]);
    expect(calls.jupiter).toEqual([]);
  });

  it("sells only the SOL left after the fees and the wallet's minimum when some was spent", async () => {
    const { deps: d, calls } = deps({ walletBalances: async () => ({ lamports: 100_000_000, usdcUnits: 0n }) });
    const result = await buildClose(request, d);
    // First quoted at the 100,000,000 held, then again at what's left after the transaction's own lamports.
    const sold = BigInt(100_000_000 - lamportsNeeded(solUsdc16Json));
    expect(calls.jupiter.map((c) => c.amountUnits)).toEqual([...Array(4).fill(100_000_000n), ...Array(4).fill(sold)]);
    expect(calls.tokens).toEqual([]);
    expect(result).toMatchObject({ ok: true, quote: { tokensInUnits: sold.toString() } });
  });

  it("refuses only when the SOL can't cover the transaction itself", async () => {
    const result = await buildClose(request, deps({ walletBalances: async () => ({ lamports: 500_000, usdcUnits: 0n }) }).deps);
    const short = BigInt(lamportsNeeded(solUsdc16Json) + 1 - 500_000);
    expect(result).toEqual({
      ok: false,
      kind: "funds",
      message: `You need ${formatUnits(short, 9)} more SOL to pay the network fee and keep your wallet's minimum balance.`,
    });
  });

  it("gives the plain reason when no route leaves room in one transaction", async () => {
    const { deps: d, calls } = deps({ jupiterBuild: async () => jupBuildJson });
    expect(await buildClose(request, d)).toMatchObject({ ok: false, kind: "tooLarge" });
    expect(calls.simulated).toBe(0);
  });

  it("sells, alone, a coin an earlier two-signature hedge left without its short", async () => {
    const { deps: d, calls } = deps({ ...holding("spotOnly", { ...hedge, spotUnits: "100000000" }), lookupTable: async () => null });
    const result = await buildClose(request, d);
    expect(result).toMatchObject({ ok: true, quote: { kind: "spotOnly", baseUnits: "0", withdrawUnits: "0", tokensInUnits: "100000000", mismatch: 0 } });
    expect(calls.phoenix).toEqual([]);
    if (result.ok) expect(result.legs.every((leg) => leg === "compute" || leg === "spot")).toBe(true);
  });

  it("sells a closed short's leftover coin before a newer buy without its short", async () => {
    const { deps: d, calls } = deps({ hedges: async () => ({ ...NONE, closing: [hedge], spotOnly: [{ ...hedge, spotUnits: "5" }] }) });
    expect((await buildClose(request, d)).ok).toBe(true);
    expect(calls.jupiter[0]).toMatchObject({ amountUnits: 161_500_645n });
  });
});

describe("buildWithdraw", () => {
  it("withdraws the idle USDC on Phoenix, fee-free, as one Phoenix transaction", async () => {
    const { deps: d, calls } = deps({ idleMarginUnits: async () => 19_607_154n });
    const result = await buildWithdraw({ wallet: WALLET }, d);
    if (!result.ok) throw new Error(result.message);
    expect(calls.withdraw).toEqual([{ authority: WALLET, withdrawUnits: 19_607_154n }]);
    expect(result.quote).toEqual({
      withdrawUnits: "19607154",
      networkFeeLamports: 13_273,
      computeUnitLimit: 330_915,
      unitsConsumed: 287_752,
      bytes: expect.any(Number),
      accounts: expect.any(Number),
      staticAccounts: expect.any(Number),
      lookupAccounts: expect.any(Number),
    });
    expect(result.legs.every((leg) => leg === "compute" || leg === "short")).toBe(true);
  });

  it("says when there's nothing idle to withdraw, or Phoenix doesn't say", async () => {
    expect(await buildWithdraw({ wallet: WALLET }, deps().deps)).toEqual({ ok: false, kind: "unavailable", message: "There's no idle USDC on Phoenix to withdraw." });
    expect(await buildWithdraw({ wallet: WALLET }, deps({ idleMarginUnits: async () => null }).deps)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "Phoenix isn't reporting your margin right now. Try again in a moment.",
    });
  });

  it("names the SOL the fee needs", async () => {
    const result = await buildWithdraw({ wallet: WALLET }, deps({ idleMarginUnits: async () => 1_000_000n, walletBalances: async () => ({ lamports: 0, usdcUnits: 0n }) }).deps);
    // 5,000 + ⌈25,000 × 1,400,000 / 10⁶⌉ = 40,000 fee at the full compute limit + 890,880 minimum.
    expect(result).toEqual({ ok: false, kind: "funds", message: "You need 0.00093088 more SOL." });
  });
});
