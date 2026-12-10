import { address, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { describe, expect, it, vi } from "vitest";
import collateralJson from "./__fixtures__/phoenix-collateral-assets.json";
import openJson from "./__fixtures__/hedge/efficient-open.json";
import holdJson from "./__fixtures__/hedge/hold-and-native.json";
import lutJson from "./__fixtures__/hedge/phoenix-lut-addresses.json";
import { buildEfficientHedge } from "./efficient-hedge";
import { instructionFromJson, parseJupiterBuild } from "./hedge-tx";
import { buildHoldHedge, type HoldHedgeDeps } from "./hold-hedge";
import { baseUnitsForUsd, formatUnits, heldUiAmount, lstShortBaseUnits, sumTokenUnits, valueUsd } from "./math";
import { parseCollateralAssets, type MarginAsset } from "./phoenix-collateral";

// Every margin token switched on, as after their mainnet tests (production: EFFICIENT_MARGIN_TOKENS).
vi.mock("./efficient-hedge-config", () => ({
  EFFICIENT_HEDGE_ENABLED: true,
  EFFICIENT_MARGIN_TOKENS: ["JitoSOL", "hSOL", "SOL", "cbBTC", "wETH", "wHYPE"],
}));

// Recorded 10 Dec 2026 for wallet 7PXm…JN97 (instructions and quotes; the same paths simulated
// against mainnet in /tmp/ff-efficient/stepb/margins.sim.ts): Phoenix's JitoSOL and native SOL
// deposit sinks, its SOL and NVDA deposit + short, Jupiter USDC → SOL.
const WALLET = address(openJson.wallet);
const TABLE = address("BnouXqk6UVhXXESoMY6UxHXrSzXYaqP7xokguFaCfJXu");
const JITOSOL = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const WSOL = "So11111111111111111111111111111111111111112";
const NVDAX = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";
const TRADER_ACCOUNT = holdJson.nativeSink.destination;
const ASSETS = parseCollateralAssets(collateralJson);
const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
// NVDAx's scaled-amount multiplier on 10 Dec 2026: UI shares per raw unit = 1.00282 ÷ 10⁸.
const NVDA_UI_PER_UNIT = 1.0028200945446666 / 1e8;

type Calls = { sink: unknown[]; phoenix: unknown[]; jupiter: unknown[]; rates: string[]; simulated: number };

function deps(overrides: Partial<HoldHedgeDeps> = {}): { deps: HoldHedgeDeps; calls: Calls } {
  const calls: Calls = { sink: [], phoenix: [], jupiter: [], rates: [], simulated: 0 };
  return {
    calls,
    deps: {
      enabled: true,
      lookupTable: async () => ({ address: TABLE, addresses: lutJson.addresses.map((a) => address(a)) }),
      traderActivated: async () => true,
      collateralAssets: async () => ASSETS,
      stakePoolRate: async (symbol) => {
        calls.rates.push(symbol);
        return openJson.stakePoolRate;
      },
      traderCollateral: async () => ({ units: 0n, maxUnits: null, hasEntry: false }),
      market: async (symbol) => (symbol === "NVDA" ? holdJson.nvdaMarket : holdJson.solMarket),
      balances: async () => ({ lamports: 1_000_000_000, usdcUnits: 100_000_000n }),
      depositSink: async (input) => {
        calls.sink.push(input);
        const sink = input.mint === null ? holdJson.nativeSink : openJson.sink;
        return { destination: address(sink.destination), before: sink.before.map(instructionFromJson), after: sink.after.map(instructionFromJson) };
      },
      jupiterBuild: async (input) => {
        calls.jupiter.push(input);
        return holdJson.jupiterUsdcSol;
      },
      phoenixInstructions: async (input) => {
        calls.phoenix.push(input);
        return (input.symbol === "NVDA" ? holdJson.nvdaShort : holdJson.solShort).map(instructionFromJson);
      },
      missingAccounts: async () => [],
      simulate: async () => {
        calls.simulated++;
        return { err: null, logs: null, unitsConsumed: 160_000 };
      },
      now: () => 1_796_900_000_000,
      latestBlockhash: async () => parseJupiterBuild(holdJson.jupiterUsdcSol).blockhash,
      priorityFee: async () => 10_000,
      spotDecimals: async (mint) => (mint === NVDAX ? 8 : 9),
      heldToken: async (_wallet, mint) => (mint === NVDAX ? { units: 10_000_000n, uiPerUnit: NVDA_UI_PER_UNIT } : { units: 1_000_000_000n, uiPerUnit: 1e-9 }),
      spotPriceUsd: async (mint) => (mint === NVDAX ? 128.9 : 59.4),
      ...overrides,
    },
  };
}

/** The transaction's instructions as program + accounts + data. */
function instructions(transaction: string) {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(transaction));
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (message.version !== 0) throw new Error("expected a v0 transaction");
  return message.instructions.map((ix) => ({
    program: message.staticAccounts[ix.programAddressIndex],
    accounts: (ix.accountIndices ?? []).map((i) => message.staticAccounts[i]),
    data: Buffer.from(ix.data ?? new Uint8Array()),
  }));
}

const withSol = (change: Partial<MarginAsset>) => ASSETS.map((a) => (a.symbol === "SOL" ? { ...a, ...change } : a));

describe("buildEfficientHedge with native SOL", () => {
  it("moves the swap's guaranteed SOL to the Phoenix trader account and shorts that, at a rate of 1", async () => {
    const { deps: d, calls } = deps();
    const result = await buildEfficientHedge({ wallet: WALLET, symbol: "SOL", amountUsd: 10, margin: "SOL" }, d);
    if (!result.ok) throw new Error(result.message);
    const minOut = BigInt(holdJson.jupiterUsdcSol.otherAmountThreshold);

    expect(calls.sink).toEqual([{ authority: WALLET, mint: null, realloc: true }]);
    // Jupiter pays the wallet (native SOL has no custody token account), and no stake pool is read.
    expect(calls.jupiter).toEqual([{ inputMint: expect.any(String), outputMint: WSOL, amountUnits: 10_000_000n, taker: WALLET, maxAccounts: 32 }]);
    expect(calls.rates).toEqual([]);
    const baseUnits = lstShortBaseUnits(sumTokenUnits([minOut.toString()], 9), 1, 2);
    expect(calls.phoenix).toMatchObject([{ symbol: "SOL", baseUnits, depositUnits: 2_000_000n }]);
    expect(result.quote.efficient).toMatchObject({ margin: "SOL", marginMint: WSOL, marginUnits: minOut.toString(), exchangeRate: 1, discountBps: 2000 });

    const transfer = instructions(result.transaction).find((ix) => ix.program === SYSTEM);
    expect(transfer?.accounts).toEqual([WALLET, TRADER_ACCOUNT]);
    expect(transfer?.data.readBigUInt64LE(4)).toBe(minOut);
  });
});

describe("buildHoldHedge, a held margin token", () => {
  const units = 63_612_831n;
  const request = { wallet: WALLET, symbol: "SOL", margin: "JitoSOL", hold: { mint: JITOSOL, units } };

  it("moves the held JitoSOL into Phoenix custody, tops up its haircut and shorts it, with no swap", async () => {
    const { deps: d, calls } = deps({ phoenixInstructions: async (input) => (calls.phoenix.push(input), openJson.short.instructions.map(instructionFromJson)) });
    const result = await buildHoldHedge(request, d);
    if (!result.ok) throw new Error(result.message);

    expect(calls.jupiter).toEqual([]);
    expect(calls.sink).toEqual([{ authority: WALLET, mint: JITOSOL, realloc: true }]);
    // 0.0636 JitoSOL × 1.31597 = 0.0837 SOL: 0.08 to the nearest lot. Valued at Phoenix's JitoSOL oracle, 20% of it in USDC.
    const jitoUsd = ASSETS.find((a) => a.symbol === "JitoSOL")!.oracle!.priceUsd;
    const spotUsd = valueUsd(sumTokenUnits([units.toString()], 9), jitoUsd);
    expect(calls.phoenix).toMatchObject([{ baseUnits: "0.08", depositUnits: BigInt(Math.trunc(spotUsd * 0.2 * 1e6)) }]);
    expect(result.quote).toMatchObject({
      held: true,
      amountUsd: spotUsd,
      spot: { usdcIn: "0", tokensOut: units.toString(), minTokensOut: units.toString(), decimals: 9, priceImpactPct: 0 },
      efficient: { margin: "JitoSOL", marginUnits: units.toString(), marginMinUnits: units.toString(), exchangeRate: openJson.stakePoolRate },
    });
    expect(result.quote.bytes).toBeLessThanOrEqual(1_232);

    // An SPL transfer of exactly the held units from the wallet's token account into custody, then SyncSpot.
    const transfer = instructions(result.transaction).find((ix) => ix.program === TOKEN && ix.data[0] === 3);
    expect(transfer?.accounts[1]).toBe(openJson.sink.destination);
    expect(transfer?.data.readBigUInt64LE(1)).toBe(units);
    expect(result.legs).toEqual(["compute", "compute", "compute", "short", "spot", "spot", ...result.legs.slice(6).map(() => "short")]);
  });

  it("moves held SOL to the trader account and counts it in the SOL the wallet needs", async () => {
    const { deps: d } = deps({ balances: async () => ({ lamports: 31_000_000, usdcUnits: 100_000_000n }) });
    const result = await buildHoldHedge({ wallet: WALLET, symbol: "SOL", margin: "SOL", hold: { mint: WSOL, units: 30_000_000n } }, d);
    // 0.03 SOL plus fees, ReallocTrader's rent and the wallet's minimum, against 0.031 held.
    expect(result).toMatchObject({ ok: false, kind: "funds", message: expect.stringMatching(/^You need [\d.]+ more SOL\.$/) });

    const funded = await buildHoldHedge({ wallet: WALLET, symbol: "SOL", margin: "SOL", hold: { mint: WSOL, units: 30_000_000n } }, deps().deps);
    if (!funded.ok) throw new Error(funded.message);
    const transfer = instructions(funded.transaction).find((ix) => ix.program === SYSTEM);
    expect(transfer?.accounts).toEqual([WALLET, TRADER_ACCOUNT]);
    expect(transfer?.data.readBigUInt64LE(4)).toBe(30_000_000n);
    expect(funded.quote.short.baseUnits).toBe("0.03");
  });

  it("refuses tokens that aren't the margin token, more than the wallet holds, or past the cap", async () => {
    expect(await buildHoldHedge({ ...request, hold: { mint: WSOL, units } }, deps().deps)).toEqual({ ok: false, kind: "unavailable", message: "Those tokens aren't JitoSOL." });
    const short = await buildHoldHedge(request, deps({ heldToken: async () => ({ units: 60_000_000n, uiPerUnit: 1e-9 }) }).deps);
    expect(short).toEqual({ ok: false, kind: "funds", message: `You need ${formatUnits(units - 60_000_000n, 9)} more JitoSOL.` });
    const capped = await buildHoldHedge(request, deps({ traderCollateral: async () => ({ units: 649_990_000_000n, maxUnits: null, hasEntry: true }) }).deps);
    expect(capped).toEqual({ ok: false, kind: "cap", message: "This would put 0.0636 JitoSOL on Phoenix; its per-trader cap leaves room for 0.01." });
  });

  it("refuses while the flag is off or the token's feed is stale", async () => {
    expect(await buildHoldHedge(request, deps({ enabled: false }).deps)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "Hedging tokens you already hold isn't switched on yet.",
    });
    const stale = ASSETS.map((a) => (a.symbol === "JitoSOL" ? { ...a, oracle: { priceUsd: 78, stale: true } } : a));
    expect(await buildHoldHedge(request, deps({ collateralAssets: async () => stale }).deps)).toMatchObject({ ok: false, message: expect.stringContaining("stale") });
    expect(await buildHoldHedge({ ...request, margin: "SOL", hold: { mint: WSOL, units } }, deps({ collateralAssets: async () => withSol({ isActive: false }) }).deps)).toEqual({
      ok: false,
      kind: "unavailable",
      message: "SOL isn't active as Phoenix margin right now.",
    });
  });
});

describe("buildHoldHedge, kept tokens (xStocks)", () => {
  const units = 3_840_243n;
  const request = { wallet: WALLET, symbol: "NVDA", margin: "usdc", hold: { mint: NVDAX, units } };

  it("puts USDC worth the shares on Phoenix and shorts the same dollars, the shares staying in the wallet", async () => {
    const { deps: d, calls } = deps();
    const result = await buildHoldHedge(request, d);
    if (!result.ok) throw new Error(result.message);
    // 0.03840243 × 1.00282 shares at $128.90 (Jupiter, per share).
    const spotUsd = valueUsd(heldUiAmount(units, NVDA_UI_PER_UNIT), 128.9);
    const baseUnits = baseUnitsForUsd(spotUsd, holdJson.nvdaMarket.markPriceUsd, holdJson.nvdaMarket.lotDecimals);
    expect(baseUnits).toBe("0.038");
    expect(calls.phoenix).toMatchObject([{ symbol: "NVDA", baseUnits, depositUnits: BigInt(Math.trunc(spotUsd * 1e6)) }]);
    expect(calls.jupiter).toEqual([]);
    expect(calls.sink).toEqual([]);
    expect(result.quote).toMatchObject({ held: true, amountUsd: spotUsd, usdcUnits: String(Math.trunc(spotUsd * 1e6)), spot: { usdcIn: "0", tokensOut: units.toString(), decimals: 8 } });
    expect(result.quote.efficient).toBeUndefined();

    // FundFlow's memo names the kept shares for the hedge's record; no token moves.
    const memo = instructions(result.transaction).find((ix) => ix.program === MEMO);
    expect(memo?.data.toString()).toBe(`fundflow:hold ${NVDAX} ${units}`);
    expect(instructions(result.transaction).some((ix) => ix.program === TOKEN)).toBe(false);
  });

  it("asks for the USDC margin and refuses more shares than the wallet holds", async () => {
    const poor = await buildHoldHedge(request, deps({ balances: async () => ({ lamports: 1_000_000_000, usdcUnits: 1_000_000n }) }).deps);
    expect(poor).toMatchObject({ ok: false, kind: "funds", message: expect.stringMatching(/^You need [\d.]+ more USDC\.$/) });
    const few = await buildHoldHedge(request, deps({ heldToken: async () => ({ units: 1_000_000n, uiPerUnit: NVDA_UI_PER_UNIT }) }).deps);
    expect(few).toEqual({ ok: false, kind: "funds", message: `You need ${formatUnits(units - 1_000_000n, 8)} more NVDA.` });
  });

  it("refuses without a price, and while the flag is off", async () => {
    expect(await buildHoldHedge(request, deps({ spotPriceUsd: async () => null }).deps)).toEqual({ ok: false, kind: "unavailable", message: "Jupiter has no price for NVDA right now." });
    expect(await buildHoldHedge(request, deps({ enabled: false }).deps)).toMatchObject({ ok: false, kind: "unavailable" });
  });
});
