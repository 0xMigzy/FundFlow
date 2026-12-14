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
  buildOpen,
  exitLiquidityRefusal,
  fundingRecheck,
  fundingRefusal,
  QUOTE_TTL_MS,
  type HedgeDeps,
  type MarketHedges,
  type PhoenixMarket,
} from "./hedge";
import { inspectTransaction, instructionFromJson, type SimulationResult } from "./hedge-tx";
import { HEDGE_TARGET_BYTES, liquidationPriceUsd, MIN_COMPUTE_UNIT_PRICE, liquidationRise, networkFeeLamports, sellPriceLimitUsd } from "./math";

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

const NO_HEDGES: MarketHedges = { open: [], spotOnly: [], closing: [] };

type Calls = {
  jupiter: number[];
  amounts: bigint[];
  excluded: (readonly string[])[];
  phoenix: unknown[];
  simulated: number;
  funding: string[];
  liquidity: string[];
  feeAccounts: Address[][];
};

function deps(overrides: Partial<HedgeDeps> = {}): { deps: HedgeDeps; calls: Calls } {
  const calls: Calls = { jupiter: [], amounts: [], excluded: [], phoenix: [], simulated: 0, funding: [], liquidity: [], feeAccounts: [] };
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
      jupiterBuild: async ({ maxAccounts, excludeDexes, amountUnits }) => {
        calls.jupiter.push(maxAccounts);
        calls.amounts.push(amountUnits);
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
// The recorded $10 USDC → SOL build, its amounts as Jupiter quotes the short's $9.7232 notional (0.16 SOL); its instructions as recorded.
const sized = { ...solBuildJson, inAmount: "9723200", outAmount: "160020000", otherAmountThreshold: "158419800" };
const direct = { ...sized, routePlan: plan([USDC_MINT, SOL_MINT]) };
const multiHop = { ...sized, routePlan: plan([USDC_MINT, BONK_MINT], [BONK_MINT, SOL_MINT]) };

/** The recorded JUP build (too large for one transaction with Phoenix's instructions), at the same amounts. */
const tooLarge = { ...jupBuildJson, inAmount: sized.inAmount, outAmount: sized.outAmount, otherAmountThreshold: sized.otherAmountThreshold };

const open = { wallet: WALLET, symbol: "SOL", mint: SOL_MINT, amountUsd: 10, leverage: 1 };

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

describe("buildOpen (one transaction: swap, deposit and short)", () => {
  it("puts the swap, the deposit and the short in one v0 transaction, simulates it and sets the limits 15% above the simulation", async () => {
    const { deps: d, calls } = deps({ simulate: async () => ({ ...okSim, loadedAccountsDataSize: 12_320_121 }) });
    const result = await buildOpen(open, d);
    if (!result.ok) throw new Error(result.message);

    // $10 at the mark is 0.16 SOL in whole 0.01 lots: the swap buys that notional, $9.7232, and 1× deposits the same as margin.
    const priceLimitUsd = sellPriceLimitUsd(MARK, 100);
    expect(calls.jupiter).toEqual([32]);
    expect(calls.amounts).toEqual([9_723_200n]);
    expect(calls.excluded).toEqual([[]]);
    expect(calls.phoenix).toEqual([{ authority: WALLET, symbol: "SOL", baseUnits: "0.16", priceLimitUsd, depositUnits: 9_723_200n }]);
    expect(result.quote).toEqual({
      symbol: "SOL",
      mint: SOL_MINT,
      decimals: 9,
      usdcInUnits: "9723200",
      tokensOutUnits: "160020000",
      minTokensOutUnits: "158419800",
      priceImpactPct: expect.any(Number),
      route: "direct",
      baseUnits: "0.16",
      lotSize: "0.01",
      multiplier: 1,
      markPriceUsd: MARK,
      priceLimitUsd,
      notionalUsd: expect.closeTo(9.7232, 10),
      marginUnits: "9723200",
      depositUnits: "9723200",
      // 0.16002 SOL bought against a 0.16 SOL short; 0.1584198 at the swap's minimum.
      mismatch: expect.closeTo(0.000125, 9),
      worstMismatch: expect.closeTo(-0.00987625, 9),
      leverage: 1,
      // $9.72 of USDC behind $9.72 of short, maintenance 2%: 2 ÷ 1.02 × the mark.
      liquidation: { priceUsd: liquidationPriceUsd({ margin: "usdc", entryPriceUsd: MARK, leverage: 1, maintenanceFraction: 0.02 }), rise: expect.closeTo(2 / 1.02 - 1, 12) },
      // 5,000 + ⌈16,247 µlamports × 347,724 CU / 10⁶⌉: Jupiter's price for the whole transaction.
      networkFeeLamports: 10_650,
      // ⌈302,368 simulated × 1.15⌉
      computeUnitLimit: 347_724,
      unitsConsumed: 302_368,
      bytes: expect.any(Number),
      accounts: expect.any(Number),
      staticAccounts: expect.any(Number),
      lookupAccounts: expect.any(Number),
    });
    expect(result.expiresAt).toBe(NOW + QUOTE_TTL_MS);
    expect(result.quotedAt).toBe(NOW);
    // Compute budget, then the swap, then Phoenix's deposit and short.
    const firstShort = result.legs.indexOf("short");
    expect(result.legs.slice(0, 3)).toEqual(["compute", "compute", "compute"]);
    expect(result.legs.slice(3, firstShort).every((leg) => leg === "spot")).toBe(true);
    expect(result.legs.slice(firstShort)).toEqual(DEPOSIT_AND_SHORT.map(() => "short"));

    const tx = inspectTransaction(result.transaction);
    expect(tx).toMatchObject({
      payer: WALLET,
      signers: 1,
      bytes: result.quote.bytes,
      computeUnitLimit: 347_724,
      computeUnitPriceMicroLamports: 16_247,
      // ⌈12,320,121 × 1.15⌉
      loadedAccountsDataLimit: 14_168_140,
      staticAccounts: result.quote.staticAccounts,
      lookupAccounts: result.quote.lookupAccounts,
    });
    expect(tx.bytes).toBeLessThanOrEqual(HEDGE_TARGET_BYTES);
    // FundFlow's Phoenix table carries most of the accounts.
    expect(result.quote.lookupAccounts).toBeGreaterThan(result.quote.staticAccounts);
    expect(result.quote.staticAccounts + result.quote.lookupAccounts).toBe(result.quote.accounts);
  });

  it("pays at least FundFlow's priority floor when Jupiter prices the route at 0", async () => {
    const result = await buildOpen(open, deps({ jupiterBuild: async () => ({ ...direct, computeBudgetInstructions: [] }) }).deps);
    if (!result.ok) throw new Error(result.message);
    expect(inspectTransaction(result.transaction).computeUnitPriceMicroLamports).toBe(MIN_COMPUTE_UNIT_PRICE);
  });

  it("needs FundFlow's lookup table and a wallet Phoenix has activated", async () => {
    expect(await buildOpen(open, deps({ lookupTable: async () => null }).deps)).toEqual({ ok: false, kind: "unavailable", message: "One-click hedges aren't set up yet." });
    expect(await buildOpen(open, deps({ traderActivated: async () => false }).deps)).toEqual({ ok: false, kind: "notActivated", message: "Activate on Phoenix first." });
  });

  it("takes the first direct route, asking for fewer accounts when a route goes through another token", async () => {
    const builds = [multiHop, direct];
    const { deps: d, calls } = deps({ jupiterBuild: async ({ maxAccounts }) => (calls.jupiter.push(maxAccounts), builds.shift()) });
    const result = await buildOpen(open, d);
    if (!result.ok) throw new Error(result.message);
    expect(calls.jupiter).toEqual([32, 24]);
    expect(result.quote.route).toBe("direct");
  });

  it("falls back to the first multi-hop route that fits when no size finds a direct one", async () => {
    // Each answer marked by its output, to see which one was built.
    const builds = [tooLarge, { ...multiHop, outAmount: "160010000" }, { ...multiHop, outAmount: "160000000" }, { ...multiHop, outAmount: "160005000" }];
    const { deps: d, calls } = deps({ jupiterBuild: async ({ maxAccounts }) => (calls.jupiter.push(maxAccounts), builds.shift()) });
    const result = await buildOpen(open, d);
    if (!result.ok) throw new Error(result.message);
    expect(calls.jupiter).toEqual([32, 24, 16, 12]);
    expect(result.quote).toMatchObject({ route: "multiHop", tokensOutUnits: "160010000" });
  });

  it("refuses when no route leaves room for the wallet's checks in one transaction, without simulating", async () => {
    const { deps: d, calls } = deps({ jupiterBuild: async ({ maxAccounts }) => (calls.jupiter.push(maxAccounts), tooLarge) });
    const result = await buildOpen(open, d);
    expect(result).toMatchObject({ ok: false, kind: "tooLarge" });
    expect(calls.jupiter).toEqual([32, 24, 16, 12]);
    expect(calls.simulated).toBe(0);
  });

  it("refuses a quote whose coins don't match the short, before simulating", async () => {
    // 0.1646 SOL for a 0.16 SOL short: 2.9% over.
    const { deps: d, calls } = deps({ jupiterBuild: async () => solBuildJson });
    expect(await buildOpen(open, d)).toEqual({
      ok: false,
      kind: "mismatch",
      message: "Jupiter's quote buys 2.9% more SOL than the short covers, so the two legs wouldn't cancel out price moves. Try again in a moment.",
    });
    expect(calls.simulated).toBe(0);
  });

  it("skips the deposit when idle USDC on Phoenix covers the margin, and asks only for the swap's USDC", async () => {
    const { deps: d, calls } = deps({ idleMarginUnits: async () => 20_000_000n, walletBalances: async () => ({ lamports: 1_000_000_000, usdcUnits: 9_723_200n }) });
    const result = await buildOpen(open, d);
    if (!result.ok) throw new Error(result.message);
    expect(calls.phoenix).toMatchObject([{ depositUnits: 0n }]);
    expect(result.quote).toMatchObject({ depositUnits: "0", marginUnits: "9723200" });
    expect(result.legs.filter((leg) => leg === "short")).toHaveLength(SHORT_ONLY.length);
  });

  it("deposits only what idle USDC doesn't cover, and asks for the swap and the deposit together", async () => {
    const partly = deps({ idleMarginUnits: async () => 4_000_000n });
    expect((await buildOpen(open, partly.deps)).ok).toBe(true);
    expect(partly.calls.phoenix).toMatchObject([{ depositUnits: 5_723_200n }]);
    // $9.7232 swap + $9.7232 margin with $5 in the wallet.
    const poor = await buildOpen(open, deps({ walletBalances: async () => ({ lamports: 1_000_000_000, usdcUnits: 5_000_000n }) }).deps);
    expect(poor).toEqual({ ok: false, kind: "funds", message: "You need 14.4464 more USDC." });
  });

  it("asks for SOL for the fee, new token accounts and the wallet's minimum", async () => {
    const { deps: d, calls } = deps({ walletBalances: async () => ({ lamports: 1_000_000, usdcUnits: 100_000_000n }), missingAccounts: async (addresses) => addresses });
    const fee = networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: 16_247, computeUnitLimit: 1_400_000 });
    expect(fee).toBe(27_746);
    const result = await buildOpen(open, d);
    expect(result).toMatchObject({ ok: false, kind: "funds" });
    expect(calls.simulated).toBe(0);
  });

  it("refuses leverage above the market's cap at this size, and FundFlow's 3×, before building anything", async () => {
    const { deps: d, calls } = deps({ market: async () => ({ ...SOL_MARKET, leverageTiers: [{ maxLeverage: 2, maxSizeBaseLots: 1_000_000 }] }) });
    expect(await buildOpen({ ...open, leverage: 3 }, d)).toEqual({ ok: false, kind: "leverage", message: "Phoenix allows up to 2× on SOL at this size." });
    expect(calls.jupiter).toEqual([]);
    expect(await buildOpen({ ...open, leverage: 4 }, deps().deps)).toEqual({ ok: false, kind: "leverage", message: "Phoenix allows up to 3× on SOL at this size." });
    const result = await buildOpen({ ...open, leverage: 3 }, deps().deps);
    if (!result.ok) throw new Error(result.message);
    expect(result.quote.depositUnits).toBe("3241066");
    // (1 + 1/3) ÷ 1.02 − 1 ≈ 30.7%
    expect(result.quote.liquidation?.rise).toBeCloseTo(0.30719, 5);
    expect(result.quote.liquidation?.rise).toBeCloseTo(liquidationRise(result.quote.liquidation!.priceUsd, MARK), 12);
  });

  it("refuses a size under one Phoenix lot", async () => {
    expect(await buildOpen({ ...open, amountUsd: 0.5 }, deps().deps)).toEqual({
      ok: false,
      kind: "tooSmall",
      message: "Phoenix's smallest SOL short is 0.01 SOL (about $0.61). Enter a larger size.",
    });
  });

  it("sizes a kilo market in whole contracts and checks the coins against the contract multiplier", async () => {
    // 1,234 kBONK (1,000 BONK each) at $0.0125: $15.425 of BONK; the quote returns 1,234,000 BONK (5 decimals).
    const kbonk = deps({
      market: async () => ({ markPriceUsd: 0.0125, lotDecimals: 0, takerFeeRate: 0.0005, leverageTiers: [{ maxLeverage: 10, maxSizeBaseLots: 1e12 }], maintenanceBps: 5000 }),
      spotDecimals: async () => 5,
      jupiterBuild: async ({ amountUnits }) => (kbonk.calls.amounts.push(amountUnits), { ...direct, routePlan: plan([USDC_MINT, BONK_MINT]), inAmount: "15425000", outAmount: "123400000000", otherAmountThreshold: "122166000000" }),
    });
    const result = await buildOpen({ ...open, symbol: "KBONK", mint: BONK_MINT, amountUsd: 15.43 }, kbonk.deps);
    if (!result.ok) throw new Error(result.message);
    expect(kbonk.calls.amounts).toEqual([15_425_000n]);
    expect(result.quote).toMatchObject({ baseUnits: "1234", multiplier: 1000, mismatch: 0 });
  });

  it("re-reads funding and exit liquidity before quoting", async () => {
    const { deps: d, calls } = deps();
    expect((await buildOpen(open, d)).ok).toBe(true);
    expect(calls.funding).toEqual(["SOL"]);
    expect(calls.liquidity).toEqual([SOL_MINT]);
    expect(await buildOpen(open, deps({ fundingRate: async () => -0.00002 }).deps)).toMatchObject({ ok: false, kind: "fundingChanged" });
    expect(await buildOpen(open, deps({ exitLiquidityUsd: async () => 500 }).deps)).toMatchObject({ ok: false, kind: "exitLiquidity" });
    expect((await buildOpen(open, deps({ exitLiquidityUsd: async () => null }).deps)).ok).toBe(true);
  });

  it("stops at a failed Phoenix short with its plain reason: the whole transaction would revert", async () => {
    // The recorded partial fill, at the short's place in this transaction (its last instruction).
    const built = await buildOpen(open, deps().deps);
    if (!built.ok) throw new Error(built.message);
    const partialFill = { ...partialFillSim, err: { InstructionError: [built.legs.length - 1, { Custom: 0x6002 }] } };
    expect(await buildOpen(open, deps({ simulate: async () => partialFill }).deps)).toEqual({
      ok: false,
      kind: "simulation",
      reason: "priceMoved",
      message: "Price moved, refresh the quote. Phoenix can't fill the whole order within 1% of the mark price right now.",
    });
  });

  it("stops at a failed swap, and marks a gone blockhash as expired", async () => {
    const slipped: SimulationResult = { err: { InstructionError: [4, { Custom: 6001 }] }, logs: [], unitsConsumed: 80_000 };
    expect(await buildOpen(open, deps({ simulate: async () => slipped }).deps)).toMatchObject({ ok: false, kind: "simulation", reason: "priceMoved" });
    expect(await buildOpen(open, deps({ simulate: async () => blockhashSim }).deps)).toEqual({
      ok: false,
      kind: "expired",
      reason: "expired",
      message: "The quote expired.",
    });
  });

  it("builds once more without the DEX whose pool failed the simulation", async () => {
    const simulations = [poolFailed(WHIRLPOOL), okSim];
    const { deps: d, calls } = deps({ simulate: async () => simulations.shift()! });
    expect((await buildOpen({ ...open, excludeDexes: ["Scorch"] }, d)).ok).toBe(true);
    expect(calls.excluded).toEqual([["Scorch"], ["Scorch", "Whirlpool"]]);
  });

  it("returns the second pool's DEX when the route fails again without the first", async () => {
    const simulations = [poolFailed(WHIRLPOOL), poolFailed(RAYDIUM_CLMM)];
    const { deps: d, calls } = deps({ simulate: async () => simulations.shift()! });
    expect(await buildOpen(open, d)).toEqual({
      ok: false,
      kind: "simulation",
      reason: "routeFailed",
      excludeDex: "Raydium CLMM",
      message: "Pool route failed, trying another route. A pool on Jupiter's route (CAMM…rWqK) failed.",
    });
    expect(calls.excluded).toEqual([[], ["Whirlpool"]]);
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
