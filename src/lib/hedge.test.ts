import { address, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import jupBuildJson from "./__fixtures__/hedge/jupiter-build-jup-max64.json";
import solBuildJson from "./__fixtures__/hedge/jupiter-build-sol.json";
import lutJson from "./__fixtures__/hedge/phoenix-lut-addresses.json";
import phoenixJson from "./__fixtures__/hedge/phoenix-hedge-ixs-sol.json";
import blockhashSim from "./__fixtures__/hedge/simulation-blockhash-not-found.json";
import okSim from "./__fixtures__/hedge/simulation-hedge-ok.json";
import partialFillSim from "./__fixtures__/hedge/simulation-hedge-partial-fill.json";
import { buildHedge, exitLiquidityRefusal, fundingRecheck, fundingRefusal, QUOTE_TTL_MS, type HedgeDeps } from "./hedge";
import { HEDGE_TARGET_BYTES, inspectTransaction, instructionFromJson, type SimulationResult } from "./hedge-tx";
import { liquidationPriceUsd, liquidationRise, sellPriceLimitUsd } from "./math";
import marketsJson from "./__fixtures__/phoenix-markets.json";

// Recorded responses (9 Dec 2026) stand in for Jupiter, Phoenix and the RPC.
const WALLET = address("D4oyhJpW2FiGazJf1VcFmDGpB7U4XS5LFmoCuoZDyevJ");
const TABLE = address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu");
const SOL_MINT = "So11111111111111111111111111111111111111112";
const NOW = 1_796_820_000_000;
// Phoenix /exchange/markets (10 Dec 2026): SOL 25× in its first tier, METADAO 3×.
const tiersOf = (symbol: string) => marketsJson.find((m) => m.symbol === symbol)!.leverageTiers;
const SOL_TIERS = tiersOf("SOL");

type Calls = { jupiter: number[]; excluded: (readonly string[])[]; phoenix: unknown[]; simulated: number; funding: string[]; liquidity: string[] };

function deps(overrides: Partial<HedgeDeps> = {}): { deps: HedgeDeps; calls: Calls } {
  const calls: Calls = { jupiter: [], excluded: [], phoenix: [], simulated: 0, funding: [], liquidity: [] };
  return {
    calls,
    deps: {
      lookupTable: async () => ({ address: TABLE, addresses: lutJson.addresses.map((a) => address(a)) }),
      traderActivated: async () => true,
      market: async () => ({ markPriceUsd: phoenixJson.markPrice, lotDecimals: 2, leverageTiers: SOL_TIERS, maintenanceBps: 5000 }),
      balances: async () => ({ lamports: 1_000_000_000, usdcUnits: 100_000_000n }),
      spotDecimals: async () => 9,
      jupiterBuild: async ({ maxAccounts, excludeDexes }) => {
        calls.jupiter.push(maxAccounts);
        calls.excluded.push(excludeDexes);
        return solBuildJson;
      },
      dexLabel: async (programId) => DEX_LABELS[programId] ?? null,
      phoenixInstructions: async (input) => {
        calls.phoenix.push(input);
        return phoenixJson.instructions.map(instructionFromJson);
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

const request = { wallet: WALLET, symbol: "SOL", mint: SOL_MINT, amountUsd: 10, leverage: 1 };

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
    "Program log: Instruction: Route",
    `Program ${pool} invoke [2]`,
    "Program log: Instruction: SwapV2",
    `Program ${pool} consumed 48671 of 1388410 compute units`,
    `Program ${pool} failed: custom program error: 0x1787`,
    `Program ${JUP} consumed 60291 of 1400000 compute units`,
    `Program ${JUP} failed: custom program error: 0x1787`,
  ],
  unitsConsumed: 60_291,
});

describe("buildHedge", () => {
  it("builds the hedge, simulates it and sets the compute limit 50% above the simulation", async () => {
    const { deps: d, calls } = deps();
    const result = await buildHedge(request, d);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(calls.jupiter).toEqual([32]);
    expect(calls.phoenix).toEqual([
      {
        authority: WALLET,
        symbol: "SOL",
        // $10 at $60.77 in 0.01 SOL lots, sold no lower than 1% under the mark.
        baseUnits: "0.16",
        priceLimitUsd: sellPriceLimitUsd(phoenixJson.markPrice, 100),
        depositUnits: 10_000_000n,
      },
    ]);
    expect(result.quote).toEqual({
      symbol: "SOL",
      amountUsd: 10,
      spot: { usdcIn: "10000000", tokensOut: "164612832", minTokensOut: "162966704", decimals: 9, priceImpactPct: expect.any(Number) },
      short: { baseUnits: "0.16", lotSize: "0.01", markPriceUsd: phoenixJson.markPrice, priceLimitUsd: sellPriceLimitUsd(phoenixJson.markPrice, 100) },
      usdcUnits: "20000000",
      // 5,000 + ⌈16,247 µlamports × 453,552 CU / 10⁶⌉
      networkFeeLamports: 12_369,
      // 302,368 simulated × 1.5
      computeUnitLimit: 453_552,
      bytes: expect.any(Number),
      accounts: expect.any(Number),
      leverage: 1,
      maxLeverage: 5,
      // $10 of USDC behind $10 of short, maintenance 2%: 2 ÷ 1.02 × the mark.
      liquidationPriceUsd: liquidationPriceUsd({ margin: "usdc", entryPriceUsd: phoenixJson.markPrice, leverage: 1, maintenanceFraction: 0.02 }),
      liquidationRise: expect.closeTo(2 / 1.02 - 1, 12),
    });
    expect(result.expiresAt).toBe(NOW + QUOTE_TTL_MS);
    expect(result.quotedAt).toBe(NOW);
    expect(calls.excluded).toEqual([[]]);

    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(result.transaction));
    const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (message.version !== 0) throw new Error("expected a v0 transaction");
    expect([...(message.instructions[0].data ?? [])]).toEqual([2, 0xb0, 0xeb, 0x06, 0x00]);
    // This RPC response didn't report loaded account data: Solana's 64 MiB maximum, still explicit.
    expect([...(message.instructions[2].data ?? [])]).toEqual([4, 0x00, 0x00, 0x00, 0x04]);
    expect(result.quote.bytes).toBeLessThanOrEqual(HEDGE_TARGET_BYTES);
    expect(inspectTransaction(result.transaction)).toMatchObject({ bytes: result.quote.bytes, computeUnitLimit: 453_552, computeUnitPriceMicroLamports: 16_247 });
  });

  it("deposits the size ÷ leverage at 3× and quotes where the short is liquidated", async () => {
    const { deps: d, calls } = deps();
    const result = await buildHedge({ ...request, leverage: 3 }, d);
    if (!result.ok) throw new Error(result.message);
    expect(calls.phoenix).toMatchObject([{ depositUnits: 3_333_333n }]);
    expect(result.quote.usdcUnits).toBe("13333333");
    expect(result.quote.leverage).toBe(3);
    const price = liquidationPriceUsd({ margin: "usdc", entryPriceUsd: phoenixJson.markPrice, leverage: 3, maintenanceFraction: 0.02 });
    expect(result.quote.liquidationPriceUsd).toBeCloseTo(price, 9);
    // (1 + 1/3) ÷ 1.02 − 1 ≈ 30.7%
    expect(result.quote.liquidationRise).toBeCloseTo(liquidationRise(price, phoenixJson.markPrice), 12);
    expect(result.quote.liquidationRise).toBeCloseTo(0.30719, 5);
  });

  it("refuses leverage above the market's cap before building anything", async () => {
    const { deps: d, calls } = deps({
      market: async () => ({ markPriceUsd: phoenixJson.markPrice, lotDecimals: 2, leverageTiers: tiersOf("METADAO"), maintenanceBps: 5000 }),
    });
    expect(await buildHedge({ ...request, leverage: 5 }, d)).toEqual({ ok: false, kind: "leverage", message: "Phoenix allows up to 3× on SOL at this size." });
    expect(calls.jupiter).toEqual([]);
    expect(calls.phoenix).toEqual([]);
  });

  it("refuses leverage the size's risk tier doesn't allow", async () => {
    // A tier of 10 SOL at 25×, then 2×: $10 is 0.16 SOL (fine), $1,000 is 16.5 SOL (second tier).
    const tiers = [
      { maxLeverage: 25, maxSizeBaseLots: 1_000 },
      { maxLeverage: 2, maxSizeBaseLots: 1_000_000 },
    ];
    const d = deps({ market: async () => ({ markPriceUsd: phoenixJson.markPrice, lotDecimals: 2, leverageTiers: tiers, maintenanceBps: 5000 }) }).deps;
    expect((await buildHedge({ ...request, leverage: 4 }, d)).ok).toBe(true);
    expect(await buildHedge({ ...request, amountUsd: 1_000, leverage: 4 }, d)).toEqual({
      ok: false,
      kind: "leverage",
      message: "Phoenix allows up to 2× on SOL at this size.",
    });
  });

  it("refuses when Phoenix doesn't publish the market's leverage limits", async () => {
    const d = deps({ market: async () => ({ markPriceUsd: phoenixJson.markPrice, lotDecimals: 2, leverageTiers: [], maintenanceBps: null }) }).deps;
    expect(await buildHedge(request, d)).toEqual({ ok: false, kind: "unavailable", message: "Phoenix isn't publishing SOL's leverage limits right now." });
  });

  it("sets the loaded-account-data limit 20% above what the simulation loaded", async () => {
    const result = await buildHedge(request, deps({ simulate: async () => ({ ...okSim, loadedAccountsDataSize: 12_320_121 }) }).deps);
    if (!result.ok) throw new Error(result.message);
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(result.transaction));
    const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (message.version !== 0) throw new Error("expected a v0 transaction");
    // ⌈12,320,121 × 1.2⌉ = 14,784,146
    expect([...(message.instructions[2].data ?? [])]).toEqual([4, 0x92, 0x96, 0xe1, 0x00]);
  });

  it("says one-click isn't set up without FundFlow's lookup table", async () => {
    const result = await buildHedge(request, deps({ lookupTable: async () => null }).deps);
    expect(result).toEqual({ ok: false, kind: "unavailable", message: "One-click hedges aren't set up yet." });
  });

  it("sends a wallet Phoenix hasn't activated to Phoenix first", async () => {
    const result = await buildHedge(request, deps({ traderActivated: async () => false }).deps);
    expect(result).toEqual({ ok: false, kind: "notActivated", message: "Activate on Phoenix first." });
  });

  it("refuses a size under one Phoenix lot", async () => {
    const result = await buildHedge({ ...request, amountUsd: 0.5 }, deps().deps);
    expect(result).toEqual({
      ok: false,
      kind: "tooSmall",
      message: "Phoenix's smallest SOL short is 0.01 SOL (about $0.61). Enter a larger size.",
    });
  });

  it("reports the exact USDC shortfall: the spot buy plus the margin", async () => {
    const result = await buildHedge(request, deps({ balances: async () => ({ lamports: 1_000_000_000, usdcUnits: 5_000_000n }) }).deps);
    expect(result).toEqual({ ok: false, kind: "funds", message: "You need 15 more USDC." });
  });

  it("reports the exact SOL shortfall: fees, new token accounts and the wallet's minimum balance", async () => {
    const { deps: d, calls } = deps({
      balances: async () => ({ lamports: 1_000_000, usdcUnits: 100_000_000n }),
      missingAccounts: async (addresses) => addresses,
    });
    const result = await buildHedge(request, d);
    // 5,000 + ⌈16,247 × 1,400,000 / 10⁶⌉ = 27,746 fee at the simulation's compute limit
    // + 2 new token accounts × 2,039,280 + 890,880 minimum balance − 1,000,000 held
    expect(result).toEqual({ ok: false, kind: "funds", message: "You need 0.003997186 more SOL." });
    expect(calls.simulated).toBe(0);
  });

  it("names both shortfalls at once", async () => {
    const result = await buildHedge(request, deps({ balances: async () => ({ lamports: 0, usdcUnits: 0n }) }).deps);
    expect(result).toEqual({ ok: false, kind: "funds", message: "You need 20 more USDC and 0.000918626 more SOL." });
  });

  it("asks Jupiter for a smaller route when the transaction is too big", async () => {
    const builds = [jupBuildJson, solBuildJson];
    const { deps: d, calls } = deps({
      jupiterBuild: async ({ maxAccounts }) => {
        calls.jupiter.push(maxAccounts);
        return builds.shift();
      },
    });
    const result = await buildHedge(request, d);
    expect(calls.jupiter).toEqual([32, 24]);
    expect(result.ok).toBe(true);
  });

  it("gives the plain reason when no route fits one transaction, without simulating", async () => {
    const { deps: d, calls } = deps({
      jupiterBuild: async ({ maxAccounts }) => {
        calls.jupiter.push(maxAccounts);
        return jupBuildJson;
      },
    });
    const result = await buildHedge(request, d);
    expect(calls.jupiter).toEqual([32, 24, 16, 12]);
    expect(calls.simulated).toBe(0);
    expect(result).toEqual({
      ok: false,
      kind: "tooLarge",
      message: "The swap route needs too many accounts for one transaction (74 of 64).",
    });
  });

  it("stops at a failed simulation with its plain reason", async () => {
    const result = await buildHedge(request, deps({ simulate: async () => partialFillSim }).deps);
    expect(result).toEqual({
      ok: false,
      kind: "simulation",
      reason: "priceMoved",
      message: "Price moved, refresh the quote. Phoenix can't fill the whole order within 1% of the mark price right now, so neither leg would happen.",
    });
  });

  it("marks a quote whose blockhash is gone as expired, for an automatic re-quote", async () => {
    const result = await buildHedge(request, deps({ simulate: async () => blockhashSim }).deps);
    expect(result).toEqual({ ok: false, kind: "expired", reason: "expired", message: "The quote expired." });
  });

  it("builds once more without the DEX whose pool failed the simulation", async () => {
    const simulations = [poolFailed(WHIRLPOOL), okSim];
    const { deps: d, calls } = deps({ simulate: async () => simulations.shift()! });
    const result = await buildHedge({ ...request, excludeDexes: ["Scorch"] }, d);
    expect(result.ok).toBe(true);
    expect(calls.excluded).toEqual([["Scorch"], ["Scorch", "Whirlpool"]]);
  });

  it("returns the second pool's DEX when the route fails again without the first", async () => {
    const simulations = [poolFailed(WHIRLPOOL), poolFailed(RAYDIUM_CLMM)];
    const { deps: d, calls } = deps({ simulate: async () => simulations.shift()! });
    expect(await buildHedge(request, d)).toEqual({
      ok: false,
      kind: "simulation",
      reason: "routeFailed",
      excludeDex: "Raydium CLMM",
      message: "Pool route failed, trying another route. A pool on Jupiter's route (CAMM…rWqK) failed.",
    });
    expect(calls.excluded).toEqual([[], ["Whirlpool"]]);
  });

  it("doesn't build again when Jupiter doesn't name the failing pool's DEX", async () => {
    const { deps: d, calls } = deps({ simulate: async () => poolFailed("9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP") });
    expect(await buildHedge(request, d)).toMatchObject({ ok: false, kind: "simulation", reason: "routeFailed" });
    expect(await buildHedge(request, d)).not.toHaveProperty("excludeDex");
    expect(calls.excluded).toEqual([[], []]);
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

describe("buildHedge's re-checks before building", () => {
  it("reads Phoenix's funding for the market and the spot token's exit liquidity", async () => {
    const { deps: d, calls } = deps();
    expect((await buildHedge(request, d)).ok).toBe(true);
    expect(calls.funding).toEqual(["SOL"]);
    expect(calls.liquidity).toEqual([SOL_MINT]);
  });

  it("refuses before quoting when funding no longer pays shorts", async () => {
    const { deps: d, calls } = deps({ fundingRate: async () => -0.00002 });
    expect(await buildHedge(request, d)).toMatchObject({ ok: false, kind: "fundingChanged" });
    expect(calls.jupiter).toEqual([]);
  });

  it("builds a hedge whose fees take longer than the 7-day example hold to pay back", async () => {
    // 0.001%/h is 8.8% a year: 25 bps of fees take 10 days to earn back, and the hedge is still built.
    expect((await buildHedge(request, deps({ fundingRate: async () => 0.00001 }).deps)).ok).toBe(true);
  });

  it("can't check a market Phoenix reports no funding for", async () => {
    expect(await buildHedge(request, deps({ fundingRate: async () => null }).deps)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "Phoenix isn't reporting SOL's funding right now, so FundFlow can't check this hedge still pays.",
    });
  });

  it("refuses a size the token's exit liquidity can't take, and builds when liquidity is unknown", async () => {
    const { deps: thin, calls } = deps({ exitLiquidityUsd: async () => 500 });
    expect(await buildHedge(request, thin)).toMatchObject({ ok: false, kind: "exitLiquidity" });
    expect(calls.jupiter).toEqual([]);
    expect((await buildHedge(request, deps({ exitLiquidityUsd: async () => null }).deps)).ok).toBe(true);
  });
});
