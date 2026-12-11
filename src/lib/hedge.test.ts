import { address, type Address, type Blockhash } from "@solana/kit";
import { describe, expect, it } from "vitest";
import jupBuildJson from "./__fixtures__/hedge/jupiter-build-jup-max64.json";
import solBuildJson from "./__fixtures__/hedge/jupiter-build-sol.json";
import lutJson from "./__fixtures__/hedge/phoenix-lut-addresses.json";
import phoenixJson from "./__fixtures__/hedge/phoenix-hedge-ixs-sol.json";
import blockhashSim from "./__fixtures__/hedge/simulation-blockhash-not-found.json";
import okSim from "./__fixtures__/hedge/simulation-hedge-ok.json";
import partialFillSim from "./__fixtures__/hedge/simulation-hedge-partial-fill.json";
import marketsJson from "./__fixtures__/phoenix-markets.json";
import {
  buildOpenShort,
  buildOpenSpot,
  exitLiquidityRefusal,
  fundingRecheck,
  fundingRefusal,
  QUOTE_TTL_MS,
  type HedgeDeps,
  type MarketHedges,
  type PhoenixMarket,
  type RecordedHedge,
} from "./hedge";
import { HEDGE_TARGET_BYTES, inspectTransaction, instructionFromJson, type SimulationResult } from "./hedge-tx";
import { liquidationPriceUsd, liquidationRise, networkFeeLamports, sellPriceLimitUsd } from "./math";

// Recorded responses (9–10 Dec 2026) stand in for Jupiter, Phoenix and the RPC:
// Jupiter /build for $10 of USDC → SOL, the Phoenix SDK's USDC deposit and
// SOL short, Phoenix /exchange/markets and simulateTransaction results.
const WALLET = address("D4oyhJpW2FiGazJf1VcFmDGpB7U4XS5LFmoCuoZDyevJ");
const TABLE = address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu");
const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const NOW = 1_796_820_000_000;
const MARK = phoenixJson.markPrice;
// Phoenix /exchange/markets (10 Dec 2026): SOL 25× in its first tier, METADAO 3×.
const tiersOf = (symbol: string) => marketsJson.find((m) => m.symbol === symbol)!.leverageTiers;
const SOL_MARKET: PhoenixMarket = { markPriceUsd: MARK, lotDecimals: 2, takerFeeRate: 0.00035, leverageTiers: tiersOf("SOL"), maintenanceBps: 5000 };
const PHOENIX_BLOCKHASH = { blockhash: "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N" as Blockhash, lastValidBlockHeight: 457_396_400n };
/** Phoenix's deposit (the first three instructions) and short, as the SDK built them. */
const DEPOSIT_AND_SHORT = phoenixJson.instructions.map(instructionFromJson);
const SHORT_ONLY = DEPOSIT_AND_SHORT.slice(3);

/** The record of a $10 SOL buy that landed without its short yet: 0.164612832 SOL. */
const bought: RecordedHedge = {
  spotMint: SOL_MINT,
  spotDecimals: 9,
  spotUnits: "164612832",
  marginUnits: "0",
  shortSize: "0",
  openedAt: 1_796_825_849,
};
const NO_HEDGES: MarketHedges = { open: [], spotOnly: [], closing: [] };

type Calls = { jupiter: number[]; excluded: (readonly string[])[]; phoenix: unknown[]; simulated: number; funding: string[]; liquidity: string[]; feeAccounts: Address[][] };

function deps(overrides: Partial<HedgeDeps> = {}): { deps: HedgeDeps; calls: Calls } {
  const calls: Calls = { jupiter: [], excluded: [], phoenix: [], simulated: 0, funding: [], liquidity: [], feeAccounts: [] };
  return {
    calls,
    deps: {
      lookupTable: async () => ({ address: TABLE, addresses: lutJson.addresses.map((a) => address(a)) }),
      traderActivated: async () => true,
      market: async () => SOL_MARKET,
      walletBalances: async () => ({ lamports: 1_000_000_000, usdcUnits: 100_000_000n }),
      tokenUnits: async () => 0n,
      spotDecimals: async () => 9,
      hedges: async () => NO_HEDGES,
      idleMarginUnits: async () => 0n,
      position: async () => null,
      jupiterBuild: async ({ maxAccounts, excludeDexes }) => {
        calls.jupiter.push(maxAccounts);
        calls.excluded.push(excludeDexes);
        return direct;
      },
      dexLabel: async (programId) => DEX_LABELS[programId] ?? null,
      phoenixShortInstructions: async (input) => {
        calls.phoenix.push(input);
        return input.depositUnits > 0n ? DEPOSIT_AND_SHORT : SHORT_ONLY;
      },
      phoenixBuyBackInstructions: async () => [],
      phoenixWithdrawInstructions: async () => [],
      latestBlockhash: async () => PHOENIX_BLOCKHASH,
      computeUnitPrice: async (accounts) => {
        calls.feeAccounts.push(accounts);
        return 25_000;
      },
      missingAccounts: async () => [],
      simulate: async () => {
        calls.simulated++;
        return okSim;
      },
      // 0.01%/h (87.6% a year) pays well past the fees; $5M of exit liquidity takes up to $50,000.
      fundingRate: async (symbol) => {
        calls.funding.push(symbol);
        return 0.0001;
      },
      exitLiquidityUsd: async (mint) => {
        calls.liquidity.push(mint);
        return 5_000_000;
      },
      now: () => NOW,
      ...overrides,
    },
  };
}

// Jupiter's routePlan (the fixtures carry none): one pool USDC → SOL, or through BONK.
const plan = (...hops: [string, string][]) => hops.map(([inputMint, outputMint]) => ({ percent: 100, swapInfo: { label: "Whirlpool", inputMint, outputMint } }));
const direct = { ...solBuildJson, routePlan: plan([USDC_MINT, SOL_MINT]) };
const multiHop = { ...solBuildJson, routePlan: plan([USDC_MINT, BONK_MINT], [BONK_MINT, SOL_MINT]) };

const openSpot = { wallet: WALLET, symbol: "SOL", mint: SOL_MINT, amountUsd: 10, leverage: 1 };
const openShort = { wallet: WALLET, symbol: "SOL", leverage: 1 };

// Jupiter's labels (GET /swap/v2/program-id-to-label, 11 Dec 2026) for two pools.
const WHIRLPOOL = address("whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc");
const RAYDIUM_CLMM = address("CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK");
const DEX_LABELS: Record<string, string> = { [WHIRLPOOL]: "Whirlpool", [RAYDIUM_CLMM]: "Raydium CLMM" };
const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
/** The swap (instruction 4) failing inside `pool`, as simulateTransaction reports it. */
const poolFailed = (pool: string): SimulationResult => ({
  err: { InstructionError: [4, { Custom: 6023 }] },
  logs: [
    `Program ${JUP} invoke [1]`,
    `Program ${pool} invoke [2]`,
    `Program ${pool} failed: custom program error: 0x1787`,
    `Program ${JUP} failed: custom program error: 0x1787`,
  ],
  unitsConsumed: 60_291,
});

describe("buildOpenSpot (step 1: buy on Jupiter)", () => {
  it("builds the swap alone, simulates it and sets the limits 15% above the simulation", async () => {
    const { deps: d, calls } = deps({ simulate: async () => ({ ...okSim, loadedAccountsDataSize: 12_320_121 }) });
    const result = await buildOpenSpot(openSpot, d);
    if (!result.ok) throw new Error(result.message);

    expect(calls.jupiter).toEqual([20]);
    expect(calls.excluded).toEqual([[]]);
    expect(calls.phoenix).toEqual([]);
    expect(result.quote).toEqual({
      symbol: "SOL",
      mint: SOL_MINT,
      decimals: 9,
      usdcInUnits: "10000000",
      tokensOutUnits: "164612832",
      minTokensOutUnits: "162966704",
      route: "direct",
      markPriceUsd: MARK,
      leverage: 1,
      // $10 of margin for step 2's short, none of it idle on Phoenix yet.
      plannedDepositUnits: "10000000",
      // $10 of USDC behind $10 of short, maintenance 2%: 2 ÷ 1.02 × the mark.
      liquidation: { priceUsd: liquidationPriceUsd({ margin: "usdc", entryPriceUsd: MARK, leverage: 1, maintenanceFraction: 0.02 }), rise: expect.closeTo(2 / 1.02 - 1, 12) },
      // 5,000 + ⌈16,247 µlamports × 347,724 CU / 10⁶⌉
      networkFeeLamports: 10_650,
      // ⌈302,368 simulated × 1.15⌉
      computeUnitLimit: 347_724,
      bytes: expect.any(Number),
      accounts: expect.any(Number),
    });
    expect(result.expiresAt).toBe(NOW + QUOTE_TTL_MS);
    expect(result.quotedAt).toBe(NOW);
    expect(result.legs.every((leg) => leg === "compute" || leg === "spot")).toBe(true);

    const tx = inspectTransaction(result.transaction);
    expect(tx).toMatchObject({
      payer: WALLET,
      signers: 1,
      bytes: result.quote.bytes,
      computeUnitLimit: 347_724,
      computeUnitPriceMicroLamports: 16_247,
      // ⌈12,320,121 × 1.15⌉
      loadedAccountsDataLimit: 14_168_140,
    });
    expect(tx.bytes).toBeLessThanOrEqual(HEDGE_TARGET_BYTES);
  });

  it("takes the first direct route, asking for fewer accounts when a route goes through another token", async () => {
    const builds = [multiHop, direct];
    const { deps: d, calls } = deps({
      jupiterBuild: async ({ maxAccounts }) => {
        calls.jupiter.push(maxAccounts);
        return builds.shift();
      },
    });
    const result = await buildOpenSpot(openSpot, d);
    if (!result.ok) throw new Error(result.message);
    expect(calls.jupiter).toEqual([20, 16]);
    expect(result.quote.route).toBe("direct");
  });

  it("falls back to the first multi-hop route that fits when no size finds a direct one", async () => {
    // Each answer marked by its output, to see which one was built.
    const builds = [jupBuildJson, { ...multiHop, outAmount: "164000000" }, { ...multiHop, outAmount: "163000000" }];
    const { deps: d, calls } = deps({
      jupiterBuild: async ({ maxAccounts }) => {
        calls.jupiter.push(maxAccounts);
        return builds.shift();
      },
    });
    const result = await buildOpenSpot(openSpot, d);
    if (!result.ok) throw new Error(result.message);
    expect(calls.jupiter).toEqual([20, 16, 12]);
    expect(result.quote).toMatchObject({ route: "multiHop", tokensOutUnits: "164000000" });
  });

  it("gives the plain reason when no route fits, without simulating", async () => {
    const { deps: d, calls } = deps({
      jupiterBuild: async ({ maxAccounts }) => {
        calls.jupiter.push(maxAccounts);
        return jupBuildJson;
      },
    });
    expect(await buildOpenSpot(openSpot, d)).toEqual({
      ok: false,
      kind: "tooLarge",
      message: "The transaction is too large for Solana (1,294 of 1,232 bytes).",
    });
    expect(calls.jupiter).toEqual([20, 16, 12]);
    expect(calls.simulated).toBe(0);
  });

  it("refuses with kind unhedged while an earlier buy on the market has no short, before anything else", async () => {
    const { deps: d, calls } = deps({ hedges: async () => ({ ...NO_HEDGES, spotOnly: [bought] }) });
    expect(await buildOpenSpot(openSpot, d)).toEqual({
      ok: false,
      kind: "unhedged",
      message: "You hold 0.164612832 SOL without a short. Short it or sell it back before you start another.",
    });
    expect(calls.jupiter).toEqual([]);
  });

  it("refuses with kind unhedged while a closed short's coin is still unsold", async () => {
    const result = await buildOpenSpot(openSpot, deps({ hedges: async () => ({ ...NO_HEDGES, closing: [bought] }) }).deps);
    expect(result).toEqual({
      ok: false,
      kind: "unhedged",
      message: "Your SOL short is closed and you still hold 0.164612832 SOL. Sell it or keep it before you start another.",
    });
  });

  it("plans only the margin idle USDC on Phoenix doesn't cover, and asks for USDC for both steps", async () => {
    const covered = await buildOpenSpot(openSpot, deps({ idleMarginUnits: async () => 25_000_000n }).deps);
    expect(covered).toMatchObject({ ok: true, quote: { plannedDepositUnits: "0" } });
    const partly = await buildOpenSpot({ ...openSpot, leverage: 2 }, deps({ idleMarginUnits: async () => 1_000_000n }).deps);
    expect(partly).toMatchObject({ ok: true, quote: { plannedDepositUnits: "4000000" } });
    // $10 swap + $10 margin with $5 in the wallet.
    const short = await buildOpenSpot(openSpot, deps({ walletBalances: async () => ({ lamports: 1_000_000_000, usdcUnits: 5_000_000n }) }).deps);
    expect(short).toEqual({ ok: false, kind: "funds", message: "You need 15 more USDC." });
  });

  it("asks for SOL for both steps' fees, new token accounts and the wallet's minimum", async () => {
    const { deps: d, calls } = deps({
      walletBalances: async () => ({ lamports: 1_000_000, usdcUnits: 100_000_000n }),
      missingAccounts: async (addresses) => addresses,
    });
    const fee = networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: 16_247, computeUnitLimit: 1_400_000 });
    expect(fee).toBe(27_746);
    // 2 fees + 1 new token account (wSOL) × 2,039,280 + 890,880 minimum − 1,000,000 held
    const result = await buildOpenSpot(openSpot, d);
    expect(result).toEqual({ ok: false, kind: "funds", message: "You need 0.001985652 more SOL." });
    expect(calls.simulated).toBe(0);
  });

  it("refuses leverage above the market's cap at this size before building anything", async () => {
    const { deps: d, calls } = deps({ market: async () => ({ ...SOL_MARKET, leverageTiers: [{ maxLeverage: 2, maxSizeBaseLots: 1_000_000 }] }) });
    expect(await buildOpenSpot({ ...openSpot, leverage: 3 }, d)).toEqual({ ok: false, kind: "leverage", message: "Phoenix allows up to 2× on SOL at this size." });
    expect(calls.jupiter).toEqual([]);
  });

  it("caps leverage at 3× even where Phoenix allows more, and quotes the liquidation at 3×", async () => {
    expect(await buildOpenSpot({ ...openSpot, leverage: 4 }, deps().deps)).toEqual({ ok: false, kind: "leverage", message: "Phoenix allows up to 3× on SOL at this size." });
    const result = await buildOpenSpot({ ...openSpot, leverage: 3 }, deps().deps);
    if (!result.ok) throw new Error(result.message);
    expect(result.quote.plannedDepositUnits).toBe("3333333");
    // (1 + 1/3) ÷ 1.02 − 1 ≈ 30.7%
    expect(result.quote.liquidation?.rise).toBeCloseTo(0.30719, 5);
    expect(result.quote.liquidation?.rise).toBeCloseTo(liquidationRise(result.quote.liquidation!.priceUsd, MARK), 12);
  });

  it("sends a wallet Phoenix hasn't activated to Phoenix first", async () => {
    expect(await buildOpenSpot(openSpot, deps({ traderActivated: async () => false }).deps)).toEqual({ ok: false, kind: "notActivated", message: "Activate on Phoenix first." });
  });

  it("refuses a size under one Phoenix lot", async () => {
    expect(await buildOpenSpot({ ...openSpot, amountUsd: 0.5 }, deps().deps)).toEqual({
      ok: false,
      kind: "tooSmall",
      message: "Phoenix's smallest SOL short is 0.01 SOL (about $0.61). Enter a larger size.",
    });
  });

  it("re-reads funding and exit liquidity before quoting", async () => {
    const { deps: d, calls } = deps();
    expect((await buildOpenSpot(openSpot, d)).ok).toBe(true);
    expect(calls.funding).toEqual(["SOL"]);
    expect(calls.liquidity).toEqual([SOL_MINT]);
    expect(await buildOpenSpot(openSpot, deps({ fundingRate: async () => -0.00002 }).deps)).toMatchObject({ ok: false, kind: "fundingChanged" });
    expect(await buildOpenSpot(openSpot, deps({ exitLiquidityUsd: async () => 500 }).deps)).toMatchObject({ ok: false, kind: "exitLiquidity" });
    expect((await buildOpenSpot(openSpot, deps({ exitLiquidityUsd: async () => null }).deps)).ok).toBe(true);
  });

  it("stops at a failed simulation with its plain reason, and marks a gone blockhash as expired", async () => {
    expect(await buildOpenSpot(openSpot, deps({ simulate: async () => blockhashSim }).deps)).toEqual({
      ok: false,
      kind: "expired",
      reason: "expired",
      message: "The quote expired.",
    });
  });

  it("builds once more without the DEX whose pool failed the simulation", async () => {
    const simulations = [poolFailed(WHIRLPOOL), okSim];
    const { deps: d, calls } = deps({ simulate: async () => simulations.shift()! });
    expect((await buildOpenSpot({ ...openSpot, excludeDexes: ["Scorch"] }, d)).ok).toBe(true);
    expect(calls.excluded).toEqual([["Scorch"], ["Scorch", "Whirlpool"]]);
  });

  it("returns the second pool's DEX when the route fails again without the first", async () => {
    const simulations = [poolFailed(WHIRLPOOL), poolFailed(RAYDIUM_CLMM)];
    const { deps: d, calls } = deps({ simulate: async () => simulations.shift()! });
    expect(await buildOpenSpot(openSpot, d)).toEqual({
      ok: false,
      kind: "simulation",
      reason: "routeFailed",
      excludeDex: "Raydium CLMM",
      message: "Pool route failed, trying another route. A pool on Jupiter's route (CAMM…rWqK) failed.",
    });
    expect(calls.excluded).toEqual([[], ["Whirlpool"]]);
  });
});

describe("buildOpenShort (step 2: short on Phoenix)", () => {
  const withBuy = (...spotOnly: RecordedHedge[]) => ({ hedges: async () => ({ ...NO_HEDGES, spotOnly }) });

  it("shorts what the buy received, rounded down to the lot, depositing its margin, as one Phoenix transaction", async () => {
    const { deps: d, calls } = deps(withBuy(bought, { ...bought, spotUnits: "999000000", openedAt: bought.openedAt + 60 }));
    const result = await buildOpenShort(openShort, d);
    if (!result.ok) throw new Error(result.message);

    // The oldest buy: 0.164612832 SOL → 0.16 SOL (0.01 lots), $9.7232 at the mark, 1×.
    const priceLimitUsd = sellPriceLimitUsd(MARK, 100);
    expect(calls.phoenix).toEqual([{ authority: WALLET, symbol: "SOL", baseUnits: "0.16", priceLimitUsd, depositUnits: 9_723_200n }]);
    expect(calls.jupiter).toEqual([]);
    expect(result.quote).toEqual({
      symbol: "SOL",
      baseUnits: "0.16",
      markPriceUsd: MARK,
      priceLimitUsd,
      depositUnits: "9723200",
      leverage: 1,
      liquidation: { priceUsd: liquidationPriceUsd({ margin: "usdc", entryPriceUsd: MARK, leverage: 1, maintenanceFraction: 0.02 }), rise: expect.closeTo(2 / 1.02 - 1, 12) },
      // 5,000 + ⌈25,000 µlamports × 347,724 CU / 10⁶⌉
      networkFeeLamports: 13_694,
      computeUnitLimit: 347_724,
      bytes: expect.any(Number),
      accounts: expect.any(Number),
    });
    expect(result.quotedAt).toBe(NOW);
    expect(result.lastValidBlockHeight).toBe("457396400");
    expect(result.legs.every((leg) => leg === "compute" || leg === "short")).toBe(true);
    expect(inspectTransaction(result.transaction)).toMatchObject({ signers: 1, blockhash: PHOENIX_BLOCKHASH.blockhash, computeUnitPriceMicroLamports: 25_000 });
    expect(result.quote.bytes).toBeLessThanOrEqual(HEDGE_TARGET_BYTES);
    // The priority fee is read for the accounts the transaction writes.
    expect(calls.feeAccounts[0].length).toBeGreaterThan(0);
  });

  it("skips the deposit when idle USDC on Phoenix covers the margin, and needs no USDC in the wallet", async () => {
    const { deps: d, calls } = deps({
      ...withBuy(bought),
      idleMarginUnits: async () => 20_000_000n,
      walletBalances: async () => ({ lamports: 1_000_000_000, usdcUnits: 0n }),
    });
    const result = await buildOpenShort(openShort, d);
    if (!result.ok) throw new Error(result.message);
    expect(calls.phoenix).toMatchObject([{ depositUnits: 0n }]);
    expect(result.quote.depositUnits).toBe("0");
    expect(inspectTransaction(result.transaction).instructions).toBe(3 + SHORT_ONLY.length);
  });

  it("deposits only what idle USDC doesn't cover", async () => {
    const { deps: d, calls } = deps({ ...withBuy(bought), idleMarginUnits: async () => 4_000_000n });
    expect((await buildOpenShort(openShort, d)).ok).toBe(true);
    expect(calls.phoenix).toMatchObject([{ depositUnits: 5_723_200n }]);
  });

  it("divides a kilo market's spot by 1,000 and rounds down to its lot", async () => {
    // 1,234,567.89012 BONK (5 decimals) is 1,234.56789012 kBONK.
    const bonk: RecordedHedge = { ...bought, spotMint: BONK_MINT, spotDecimals: 5, spotUnits: "123456789012" };
    const kbonk = (lotDecimals: number): Partial<HedgeDeps> => ({
      ...withBuy(bonk),
      market: async () => ({ markPriceUsd: 0.0125, lotDecimals, takerFeeRate: 0.0005, leverageTiers: [{ maxLeverage: 10, maxSizeBaseLots: 1e12 }], maintenanceBps: 5000 }),
    });
    const whole = deps(kbonk(0));
    expect(await buildOpenShort({ ...openShort, symbol: "KBONK" }, whole.deps)).toMatchObject({ ok: true, quote: { baseUnits: "1234" } });
    // 1,234 kBONK × $0.0125 = $15.425 of margin at 1×.
    expect(whole.calls.phoenix).toMatchObject([{ symbol: "KBONK", baseUnits: "1234", depositUnits: 15_425_000n }]);
    const tens = deps(kbonk(-1));
    expect(await buildOpenShort({ ...openShort, symbol: "KBONK" }, tens.deps)).toMatchObject({ ok: true, quote: { baseUnits: "1230" } });
  });

  it("says when there's no buy waiting for its short", async () => {
    expect(await buildOpenShort(openShort, deps().deps)).toEqual({ ok: false, kind: "unavailable", message: "There's no SOL bought without a short to hedge." });
  });

  it("refuses a buy smaller than Phoenix's smallest short", async () => {
    const result = await buildOpenShort(openShort, deps(withBuy({ ...bought, spotUnits: "9000000" })).deps);
    expect(result).toEqual({
      ok: false,
      kind: "tooSmall",
      message: "Phoenix's smallest SOL short is 0.01 SOL, more than the coin you bought. Sell it back to USDC instead.",
    });
  });

  it("re-checks leverage against Phoenix's tiers at the size and funding, read now", async () => {
    const lowered = deps({ ...withBuy(bought), market: async () => ({ ...SOL_MARKET, leverageTiers: tiersOf("METADAO").map((t) => ({ ...t, maxLeverage: 2 })) }) });
    expect(await buildOpenShort({ ...openShort, leverage: 3 }, lowered.deps)).toEqual({ ok: false, kind: "leverage", message: "Phoenix allows up to 2× on SOL at this size." });
    expect(lowered.calls.phoenix).toEqual([]);
    expect(await buildOpenShort(openShort, deps({ ...withBuy(bought), fundingRate: async () => -0.00002 }).deps)).toMatchObject({ ok: false, kind: "fundingChanged" });
  });

  it("names the USDC the deposit lacks and stops at a failed simulation", async () => {
    const poor = deps({ ...withBuy(bought), walletBalances: async () => ({ lamports: 1_000_000_000, usdcUnits: 1_000_000n }) });
    expect(await buildOpenShort(openShort, poor.deps)).toEqual({ ok: false, kind: "funds", message: "You need 8.7232 more USDC." });
    // The recorded partial fill, at the short's place in this transaction (instruction 6).
    const partialFill = { ...partialFillSim, err: { InstructionError: [6, { Custom: 0x6002 }] } };
    expect(await buildOpenShort(openShort, deps({ ...withBuy(bought), simulate: async () => partialFill }).deps)).toEqual({
      ok: false,
      kind: "simulation",
      reason: "priceMoved",
      message: "Price moved, refresh the quote. Phoenix can't fill the whole order within 1% of the mark price right now.",
    });
  });
});

describe("fundingRefusal", () => {
  it("refuses funding that no longer pays shorts", () => {
    expect(fundingRefusal({ symbol: "SOL", hourlyRate: -0.00002 })).toEqual({
      ok: false,
      kind: "fundingChanged",
      message: "Funding on SOL no longer pays shorts (−17.5% a year now), so this hedge would lose money.",
    });
    expect(fundingRefusal({ symbol: "SOL", hourlyRate: 0 })?.kind).toBe("fundingChanged");
  });

  it("lets any funding that pays shorts through, however slowly it earns back the fees", () => {
    expect(fundingRefusal({ symbol: "SOL", hourlyRate: 0.0001 })).toBeNull();
    expect(fundingRefusal({ symbol: "SOL", hourlyRate: 0.000001 })).toBeNull();
  });

  it("comes back from the simulate step in its verdict shape", () => {
    expect(fundingRecheck({ symbol: "SOL", hourlyRate: -0.00002 })).toEqual({
      ok: false,
      expired: false,
      kind: "fundingChanged",
      message: "Funding on SOL no longer pays shorts (−17.5% a year now), so this hedge would lose money.",
    });
    expect(fundingRecheck({ symbol: "SOL", hourlyRate: 0.0001 })).toBeNull();
  });
});

describe("exitLiquidityRefusal", () => {
  it("refuses a size over 1% of exit liquidity and names the most that fits", () => {
    expect(exitLiquidityRefusal({ token: "SOL", amountUsd: 10, liquidityUsd: 500 })).toEqual({
      ok: false,
      kind: "exitLiquidity",
      message: "$10 is more than 1% of the $500 in SOL's top Solana pools, so selling it later could move the price. Enter $5 or less.",
    });
  });

  it("lets a size at the limit through, and doesn't refuse when liquidity is unknown", () => {
    expect(exitLiquidityRefusal({ token: "SOL", amountUsd: 5, liquidityUsd: 500 })).toBeNull();
    expect(exitLiquidityRefusal({ token: "SOL", amountUsd: 10_000_000, liquidityUsd: null })).toBeNull();
  });
});
