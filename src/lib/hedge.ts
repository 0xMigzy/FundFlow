// One-click Phoenix hedge: checks and builds the unsigned transaction the user's
// wallet signs. Spot: buy the coin with USDC through Jupiter. Short: deposit the
// same USDC as Phoenix margin and sell the same dollar size as a market order
// that must fill completely within 1% of the mark, or the whole transaction,
// swap included, fails. Everything outside (Jupiter, Phoenix, the RPC) comes in
// as `deps`, so the steps run the same on recorded responses in tests.
import type { Address, Instruction } from "@solana/kit";

import {
  assembleHedge,
  ataCreations,
  computeUnitPriceOf,
  explainSimulation,
  HEDGE_SLIPPAGE_BPS,
  jupiterLookupTables,
  jupiterSwapInstructions,
  parseJupiterBuild,
  type AssembledHedge,
  type JupiterBuild,
  type SimulationResult,
} from "@/lib/hedge-tx";
import {
  baseUnitsForUsd,
  computeUnitLimitFor,
  formatUnits,
  formatUsd,
  hedgeUsdcUnits,
  lotSize,
  MAX_COMPUTE_UNITS,
  networkFeeLamports,
  sellPriceLimitUsd,
  shortfallUnits,
  usdToUnits,
} from "@/lib/math";

/** How long a preview's quote stands before it's fetched again. Blockhashes last about 60–90 seconds. */
export const QUOTE_TTL_MS = 30_000;
/** Jupiter route sizes to try, largest first (docs/research/atomic-hedges.md: ≤ 32 for v0). */
const MAX_ACCOUNTS_STEPS = [32, 24, 16] as const;
/** Rent for a token account (165 bytes) and the minimum a wallet must keep after fees. */
const TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280n;
const WALLET_MINIMUM_LAMPORTS = 890_880n;
const USDC_DECIMALS = 6;
const SOL_DECIMALS = 9;

export type HedgeDeps = {
  /** FundFlow's Phoenix lookup table (NEXT_PUBLIC_PHOENIX_LUT), or null when it isn't set up. */
  lookupTable(): Promise<{ address: Address; addresses: Address[] } | null>;
  traderActivated(wallet: Address): Promise<boolean>;
  market(symbol: string): Promise<{ markPriceUsd: number; lotDecimals: number }>;
  /** SOL in lamports and USDC (raw units) in the wallet's main USDC account. */
  balances(wallet: Address): Promise<{ lamports: number; usdcUnits: bigint }>;
  spotDecimals(mint: string): Promise<number>;
  /** Raw Jupiter /build response for USDC → `outputMint`. */
  jupiterBuild(input: { outputMint: string; usdcUnits: bigint; taker: Address; maxAccounts: number }): Promise<unknown>;
  phoenixInstructions(input: {
    authority: Address;
    symbol: string;
    baseUnits: string;
    priceLimitUsd: number;
    depositUnits: bigint;
  }): Promise<Instruction[]>;
  /** The addresses that don't exist on-chain yet. */
  missingAccounts(addresses: Address[]): Promise<Address[]>;
  simulate(transactionBase64: string): Promise<SimulationResult>;
  now(): number;
};

export type HedgeRequest = { wallet: Address; symbol: string; mint: string; amountUsd: number };

/** What the preview shows; raw amounts as strings so they survive JSON. */
export type HedgeQuote = {
  symbol: string;
  amountUsd: number;
  spot: { usdcIn: string; tokensOut: string; minTokensOut: string; decimals: number; priceImpactPct: number };
  short: { baseUnits: string; markPriceUsd: number; priceLimitUsd: number };
  /** USDC the hedge spends: the spot buy and the margin. */
  usdcUnits: string;
  networkFeeLamports: number;
  computeUnitLimit: number;
  bytes: number;
  accounts: number;
};

export type HedgeFailureKind = "unavailable" | "notActivated" | "tooSmall" | "funds" | "tooLarge" | "simulation" | "expired";

export type HedgeBuild =
  | { ok: true; transaction: string; lastValidBlockHeight: string; expiresAt: number; quote: HedgeQuote }
  | { ok: false; kind: HedgeFailureKind; message: string };

const fail = (kind: HedgeFailureKind, message: string): HedgeBuild => ({ ok: false, kind, message });

export async function buildHedge(req: HedgeRequest, deps: HedgeDeps): Promise<HedgeBuild> {
  const table = await deps.lookupTable();
  if (!table) return fail("unavailable", "One-click hedges aren't set up yet.");
  if (!(await deps.traderActivated(req.wallet))) return fail("notActivated", "Activate on Phoenix first.");

  const { markPriceUsd, lotDecimals } = await deps.market(req.symbol);
  const baseUnits = baseUnitsForUsd(req.amountUsd, markPriceUsd, lotDecimals);
  if (baseUnits === "0") {
    const lot = lotSize(lotDecimals);
    return fail(
      "tooSmall",
      `Phoenix's smallest ${req.symbol} short is ${lot} ${req.symbol} (about ${formatUsd(Number(lot) * markPriceUsd)}). Enter a larger size.`
    );
  }

  const depositUnits = usdToUnits(req.amountUsd, USDC_DECIMALS);
  const priceLimitUsd = sellPriceLimitUsd(markPriceUsd, HEDGE_SLIPPAGE_BPS);
  const [balances, decimals, phoenix] = await Promise.all([
    deps.balances(req.wallet),
    deps.spotDecimals(req.mint),
    deps.phoenixInstructions({ authority: req.wallet, symbol: req.symbol, baseUnits, priceLimitUsd, depositUnits }),
  ]);

  // Largest route that fits one transaction.
  let jupiter: JupiterBuild | null = null;
  let assembled: AssembledHedge | null = null;
  for (const maxAccounts of MAX_ACCOUNTS_STEPS) {
    jupiter = parseJupiterBuild(
      await deps.jupiterBuild({ outputMint: req.mint, usdcUnits: depositUnits, taker: req.wallet, maxAccounts })
    );
    assembled = assemble(req.wallet, jupiter, phoenix, table, MAX_COMPUTE_UNITS);
    if (assembled.ok) break;
  }
  if (!jupiter || !assembled) return fail("tooLarge", "No swap route fits one transaction.");
  if (!assembled.ok) return fail("tooLarge", assembled.message);

  // Funds, before simulating: the simulation's fee is priced at the full compute limit.
  const price = computeUnitPriceOf(jupiter);
  const newAccounts = await deps.missingAccounts(ataCreations([...jupiterSwapInstructions(jupiter), ...phoenix]));
  const lamportsNeeded =
    BigInt(networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: price, computeUnitLimit: MAX_COMPUTE_UNITS })) +
    BigInt(newAccounts.length) * TOKEN_ACCOUNT_RENT_LAMPORTS +
    WALLET_MINIMUM_LAMPORTS;
  const usdcShort = shortfallUnits(balances.usdcUnits, hedgeUsdcUnits(req.amountUsd));
  const solShort = shortfallUnits(BigInt(balances.lamports), lamportsNeeded);
  if (usdcShort > 0n || solShort > 0n) {
    const parts = [
      ...(usdcShort > 0n ? [`${formatUnits(usdcShort, USDC_DECIMALS)} more USDC`] : []),
      ...(solShort > 0n ? [`${formatUnits(solShort, SOL_DECIMALS)} more SOL`] : []),
    ];
    return fail("funds", `You need ${parts.join(" and ")}.`);
  }

  const verdict = explainSimulation(await deps.simulate(assembled.transaction), assembled.legs);
  if (!verdict.ok) return fail(verdict.expired ? "expired" : "simulation", verdict.message);

  const computeUnitLimit = computeUnitLimitFor(verdict.unitsConsumed);
  const final = assemble(req.wallet, jupiter, phoenix, table, computeUnitLimit);
  if (!final.ok) return fail("tooLarge", final.message);

  return {
    ok: true,
    transaction: final.transaction,
    lastValidBlockHeight: jupiter.blockhash.lastValidBlockHeight.toString(),
    expiresAt: deps.now() + QUOTE_TTL_MS,
    quote: {
      symbol: req.symbol,
      amountUsd: req.amountUsd,
      spot: {
        usdcIn: jupiter.inAmount.toString(),
        tokensOut: jupiter.outAmount.toString(),
        minTokensOut: jupiter.minOutAmount.toString(),
        decimals,
        priceImpactPct: jupiter.priceImpactPct,
      },
      short: { baseUnits, markPriceUsd, priceLimitUsd },
      usdcUnits: hedgeUsdcUnits(req.amountUsd).toString(),
      networkFeeLamports: networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: price, computeUnitLimit }),
      computeUnitLimit,
      bytes: final.bytes,
      accounts: final.accounts,
    },
  };
}

function assemble(
  payer: Address,
  jupiter: JupiterBuild,
  phoenix: Instruction[],
  table: { address: Address; addresses: Address[] },
  computeUnitLimit: number
): AssembledHedge {
  return assembleHedge({
    payer,
    blockhash: jupiter.blockhash,
    swap: jupiterSwapInstructions(jupiter),
    phoenix,
    computeUnitLimit,
    computeUnitPrice: computeUnitPriceOf(jupiter),
    lookupTables: { ...jupiterLookupTables(jupiter), [table.address]: table.addresses },
  });
}
