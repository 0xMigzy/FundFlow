// One-click Phoenix hedge: checks and builds the unsigned transaction the user's
// wallet signs. Spot: buy the coin with USDC through Jupiter. Short: deposit the
// same USDC as Phoenix margin and sell the same dollar size as a market order
// that must fill completely within 1% of the mark, or the whole transaction,
// swap included, fails. Everything outside (Jupiter, Phoenix, the RPC) comes in
// as `deps`, so the steps run the same on recorded responses in tests. Closing
// shares buildAtomic (src/lib/hedge-close.ts).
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
  type Leg,
  type SimulationResult,
} from "@/lib/hedge-tx";
import {
  baseUnitsForUsd,
  computeUnitLimitFor,
  loadedAccountsDataLimitFor,
  MAX_LOADED_ACCOUNTS_DATA_BYTES,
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
import { USDC_MINT } from "@/lib/wallet";

/** How long a preview's quote stands before it's fetched again. Blockhashes last about 60–90 seconds. */
export const QUOTE_TTL_MS = 30_000;
/** Jupiter route sizes to try, largest first (docs/research/atomic-hedges.md: ≤ 32 for v0). */
const MAX_ACCOUNTS_STEPS = [32, 24, 16] as const;
/** Rent for a token account (165 bytes) and the minimum a wallet must keep after fees. */
const TOKEN_ACCOUNT_RENT_LAMPORTS = BigInt(2_039_280);
const WALLET_MINIMUM_LAMPORTS = BigInt(890_880);
const USDC_DECIMALS = 6;
export const SOL_DECIMALS = 9;

export type HedgeDeps = {
  /** FundFlow's Phoenix lookup table (NEXT_PUBLIC_PHOENIX_LUT), or null when it isn't set up. */
  lookupTable(): Promise<{ address: Address; addresses: Address[] } | null>;
  traderActivated(wallet: Address): Promise<boolean>;
  market(symbol: string): Promise<{ markPriceUsd: number; lotDecimals: number }>;
  /** SOL in lamports and USDC (raw units) in the wallet's main USDC account. */
  balances(wallet: Address): Promise<{ lamports: number; usdcUnits: bigint }>;
  spotDecimals(mint: string): Promise<number>;
  /** Raw Jupiter /build response for `amountUnits` of `inputMint` → `outputMint`. */
  jupiterBuild(input: { inputMint: string; outputMint: string; amountUnits: bigint; taker: Address; maxAccounts: number }): Promise<unknown>;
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
  /** `baseUnits` is the size rounded down to whole lots of `lotSize`. */
  short: { baseUnits: string; lotSize: string; markPriceUsd: number; priceLimitUsd: number };
  /** USDC the hedge spends: the spot buy and the margin. */
  usdcUnits: string;
  networkFeeLamports: number;
  computeUnitLimit: number;
  bytes: number;
  accounts: number;
};

export type HedgeFailureKind = "unavailable" | "notActivated" | "tooSmall" | "funds" | "tooLarge" | "simulation" | "expired";

export type HedgeBuild =
  | { ok: true; transaction: string; legs: Leg[]; lastValidBlockHeight: string; expiresAt: number; quote: HedgeQuote }
  | HedgeFailure;

export type HedgeFailure = { ok: false; kind: HedgeFailureKind; message: string };

export const fail = (kind: HedgeFailureKind, message: string): HedgeFailure => ({ ok: false, kind, message });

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

  const built = await buildAtomic({
    wallet: req.wallet,
    table,
    phoenix,
    jupiterBuild: (maxAccounts) =>
      deps.jupiterBuild({ inputMint: USDC_MINT, outputMint: req.mint, amountUnits: depositUnits, taker: req.wallet, maxAccounts }),
    shortfalls: (lamportsNeeded) => [
      ...unitsShort(balances.usdcUnits, hedgeUsdcUnits(req.amountUsd), USDC_DECIMALS, "USDC"),
      ...unitsShort(BigInt(balances.lamports), lamportsNeeded, SOL_DECIMALS, "SOL"),
    ],
    deps,
  });
  if (!built.ok) return built;
  const { jupiter } = built;

  return {
    ok: true,
    transaction: built.transaction,
    legs: built.legs,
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
      short: { baseUnits, lotSize: lotSize(lotDecimals), markPriceUsd, priceLimitUsd },
      usdcUnits: hedgeUsdcUnits(req.amountUsd).toString(),
      networkFeeLamports: built.networkFeeLamports,
      computeUnitLimit: built.computeUnitLimit,
      bytes: built.bytes,
      accounts: built.accounts,
    },
  };
}

/** "N more TOKEN" when `have` is short of `need`. */
export function unitsShort(have: bigint, need: bigint, decimals: number, token: string): string[] {
  const short = shortfallUnits(have, need);
  return short > BigInt(0) ? [`${formatUnits(short, decimals)} more ${token}`] : [];
}

/** A transaction that passed every check, ready for the wallet. */
export type CheckedBuild = {
  ok: true;
  transaction: string;
  /** Each instruction's leg, so the check right before signing can name the failing one. */
  legs: Leg[];
  lastValidBlockHeight: bigint;
  bytes: number;
  accounts: number;
  computeUnitLimit: number;
  networkFeeLamports: number;
};

export type AtomicBuild = CheckedBuild & { jupiter: JupiterBuild };

type Table = { address: Address; addresses: Address[] };
type Blockhash = JupiterBuild["blockhash"];

/**
 * The checks every one-click transaction shares, in order: Jupiter's largest
 * route that fits one v0 transaction with the Phoenix instructions, enough
 * funds (`shortfalls` gets the lamports the transaction itself needs: fee at
 * the full compute limit, new token accounts, the wallet's minimum balance),
 * a passing simulation, then the compute limit set from what it used. The
 * transaction runs the swap, then `phoenix`.
 */
export async function buildAtomic(input: {
  wallet: Address;
  table: Table;
  phoenix: Instruction[];
  jupiterBuild: (maxAccounts: number) => Promise<unknown>;
  shortfalls: (lamportsForTransaction: bigint) => string[];
  deps: Pick<HedgeDeps, "missingAccounts" | "simulate">;
}): Promise<AtomicBuild | HedgeFailure> {
  const { wallet, table, phoenix } = input;
  let parts: Parts | null = null;
  let jupiter: JupiterBuild | null = null;
  let assembled: AssembledHedge | null = null;
  for (const maxAccounts of MAX_ACCOUNTS_STEPS) {
    jupiter = parseJupiterBuild(await input.jupiterBuild(maxAccounts));
    parts = {
      swap: jupiterSwapInstructions(jupiter),
      phoenix,
      blockhash: jupiter.blockhash,
      computeUnitPrice: computeUnitPriceOf(jupiter),
      lookupTables: { ...jupiterLookupTables(jupiter), [table.address]: table.addresses },
    };
    assembled = assemble(wallet, parts, MAX_COMPUTE_UNITS, MAX_LOADED_ACCOUNTS_DATA_BYTES);
    if (assembled.ok) break;
  }
  if (!parts || !jupiter || !assembled) return fail("tooLarge", "No swap route fits one transaction.");
  const checked = await check(wallet, parts, assembled, input.shortfalls, input.deps);
  return checked.ok ? { ...checked, jupiter } : checked;
}

/** Funds (before simulating: the simulation's fee is priced at the full compute limit), the simulation, then the final limits. */
async function check(
  wallet: Address,
  parts: Parts,
  assembled: AssembledHedge,
  shortfalls: (lamportsForTransaction: bigint) => string[],
  deps: Pick<HedgeDeps, "missingAccounts" | "simulate">
): Promise<CheckedBuild | HedgeFailure> {
  if (!assembled.ok) return fail("tooLarge", assembled.message);
  const price = parts.computeUnitPrice;
  const newAccounts = await deps.missingAccounts(ataCreations([...parts.swap, ...parts.phoenix]));
  const lamportsNeeded =
    BigInt(networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: price, computeUnitLimit: MAX_COMPUTE_UNITS })) +
    BigInt(newAccounts.length) * TOKEN_ACCOUNT_RENT_LAMPORTS +
    WALLET_MINIMUM_LAMPORTS;
  const short = shortfalls(lamportsNeeded);
  if (short.length) return fail("funds", `You need ${short.join(" and ")}.`);

  const verdict = explainSimulation(await deps.simulate(assembled.transaction), assembled.legs);
  if (!verdict.ok) return fail(verdict.expired ? "expired" : "simulation", verdict.message);

  const computeUnitLimit = computeUnitLimitFor(verdict.unitsConsumed);
  const loadedAccountsDataLimit = loadedAccountsDataLimitFor(verdict.loadedAccountsDataSize);
  const final = assemble(wallet, parts, computeUnitLimit, loadedAccountsDataLimit);
  if (!final.ok) return fail("tooLarge", final.message);
  return {
    ok: true,
    transaction: final.transaction,
    legs: final.legs,
    lastValidBlockHeight: parts.blockhash.lastValidBlockHeight,
    bytes: final.bytes,
    accounts: final.accounts,
    computeUnitLimit,
    networkFeeLamports: networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: price, computeUnitLimit }),
  };
}

type Parts = {
  swap: Instruction[];
  phoenix: Instruction[];
  blockhash: Blockhash;
  computeUnitPrice: number;
  lookupTables: Record<Address, Address[]>;
};

function assemble(payer: Address, parts: Parts, computeUnitLimit: number, loadedAccountsDataLimit: number): AssembledHedge {
  return assembleHedge({
    payer,
    blockhash: parts.blockhash,
    swap: parts.swap,
    phoenix: parts.phoenix,
    computeUnitLimit,
    computeUnitPrice: parts.computeUnitPrice,
    loadedAccountsDataLimit,
    lookupTables: parts.lookupTables,
  });
}
