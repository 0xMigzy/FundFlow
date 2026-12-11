// One-click Phoenix hedge: checks and builds the unsigned transaction the user's
// wallet signs. Spot: buy the coin with USDC through Jupiter. Short: deposit the
// same USDC as Phoenix margin and sell the same dollar size as a market order
// that must fill completely within 1% of the mark, or the whole transaction,
// swap included, fails. Everything outside (Jupiter, Phoenix, the RPC) comes in
// as `deps`, so the steps run the same on recorded responses in tests. Closing
// shares buildAtomic (src/lib/hedge-close.ts).
//
// What is revalidated server-side before the wallet opens, never taken from
// Earn's cached table:
// - POST /api/hedge (buildHedge, buildEfficientHedge):
//   1. FundFlow's lookup table and the wallet's Phoenix activation;
//   2. efficient: the flag, the token's rollout and Phoenix's live collateral
//      registry (active, backs this perp, oracle not stale), its stake-pool
//      rate, the wallet's Phoenix balance and the per-trader and global caps;
//   3. Phoenix's market read now: mark price, lot size (the smallest short),
//      taker fee and leverage tiers; the leverage against the tier for this
//      size, the 5× ceiling, an efficient token's 1 ÷ (1 − discount) and the
//      tier's initial margin (kind "leverage");
//   4. Phoenix's current funding rate, read now (executionRecheck, kind
//      "fundingChanged"): it must still pay shorts, and funding (plus staking)
//      over the hedge type's hold must still beat the fees (the row's fees:
//      Phoenix taker fee twice, its spread, the Jupiter round trip);
//   5. exit liquidity of the token bought (the margin token for an efficient
//      hedge), pool reserves via CoinGecko at most 10 minutes old (kind
//      "exitLiquidity"): the size must stay within MAX_EXIT_LIQUIDITY_SHARE;
//      unknown liquidity is not refused, as on Earn;
//   6. a fresh Jupiter route for the exact size, with its slippage minimum
//      (HEDGE_SLIPPAGE_BPS), and the short's price limit 1% under the mark,
//      so the swap and the fill are bounded on-chain;
//   7. collateral: the USDC deposit (size ÷ leverage, or the haircut top-up),
//      the wallet's USDC and SOL for fees, rent and new accounts;
//   8. that it fits one v0 transaction, then a simulation of it, and compute
//      limits set from what the simulation used.
// - POST /api/hedge/simulate, right before signing: Phoenix's leverage limit
//   read again (kind "leverageChanged"), Phoenix's funding read again (kind
//   "fundingChanged"), and the exact transaction simulated once more.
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
import { hedgeTypeOf, holdDaysFor } from "@/lib/earn-view";
import { MAX_EXIT_LIQUIDITY_SHARE } from "@/lib/hedge-checks";
import {
  baseUnitsForUsd,
  computeUnitLimitFor,
  efficientMaxLeverage,
  efficientTopUpUsd,
  exitLiquidityLimitUsd,
  formatCompactUsd,
  formatInteger,
  formatLeverage,
  formatPercent,
  fundingAprFromHourlyRate,
  leverageLimitsFrom,
  liquidationPriceUsd,
  liquidationRise,
  loadedAccountsDataLimitFor,
  maintenanceMarginFraction,
  MAX_LOADED_ACCOUNTS_DATA_BYTES,
  maxLeverageAt,
  formatUnits,
  formatUsd,
  hedgeUsdcUnits,
  lotSize,
  MAX_COMPUTE_UNITS,
  networkFeeLamports,
  rowReturn,
  sellPriceLimitUsd,
  shortfallUnits,
  usdToUnits,
  type RowReturnInputs,
} from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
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
const PHOENIX_PROGRAM = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";

export type HedgeDeps = {
  /** FundFlow's Phoenix lookup table (NEXT_PUBLIC_PHOENIX_LUT), or null when it isn't set up. */
  lookupTable(): Promise<{ address: Address; addresses: Address[] } | null>;
  traderActivated(wallet: Address): Promise<boolean>;
  market(symbol: string): Promise<PhoenixMarket>;
  /** SOL in lamports and USDC (raw units) in the wallet's main USDC account. */
  balances(wallet: Address): Promise<{ lamports: number; usdcUnits: bigint }>;
  spotDecimals(mint: string): Promise<number>;
  /** Raw Jupiter /build response for `amountUnits` of `inputMint` → `outputMint`, paid into `destinationTokenAccount` when set. */
  jupiterBuild(input: {
    inputMint: string;
    outputMint: string;
    amountUnits: bigint;
    taker: Address;
    maxAccounts: number;
    destinationTokenAccount?: Address;
  }): Promise<unknown>;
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
  /** Phoenix's current funding for the market, fraction per hour, read now; null when Phoenix doesn't report it. */
  fundingRate(symbol: string): Promise<number | null>;
  /** Exit liquidity (USD in the token's top Solana pools); null when unknown. */
  exitLiquidityUsd(mint: string): Promise<number | null>;
  now(): number;
};

/** A Phoenix perp's price, lot and live leverage tiers (sizes in base lots, smallest first; maintenance as a share of initial margin, bps). */
export type PhoenixMarket = {
  markPriceUsd: number;
  lotDecimals: number;
  leverageTiers: readonly { maxLeverage: number; maxSizeBaseLots: number }[];
  maintenanceBps: number | null;
};

/**
 * What the funding re-check prices a hedge with: the row's fees, staking and
 * capital per $1 (src/lib/math.ts rowReturn) and its hedge type's hold
 * (src/lib/earn-view.ts holdDaysFor). The funding rate itself is read again.
 */
export type HedgeEconomics = Omit<RowReturnInputs, "hourlyRate"> & { holdDays: number };

/** A listed row's economics for the re-check, at its hedge type's hold. */
export function rowEconomics(row: SpotRow): HedgeEconomics {
  return {
    feesBps: row.feesBps,
    stakingYield: row.stakingYield,
    capitalPerDollar: row.capitalPerDollar,
    marginOption: row.marginOption,
    holdDays: holdDaysFor(hedgeTypeOf(row)),
  };
}

/** `leverage`: the short's size ÷ the margin behind it (1×–5×; an efficient hedge up to its token's 1 ÷ (1 − discount)). */
export type HedgeRequest = { wallet: Address; symbol: string; mint: string; amountUsd: number; leverage: number; economics: HedgeEconomics };

/** What the preview shows; raw amounts as strings so they survive JSON. */
export type HedgeQuote = {
  symbol: string;
  amountUsd: number;
  /** For an efficient hedge `tokensOut` is the margin token (JitoSOL) bought and deposited on Phoenix. */
  spot: { usdcIn: string; tokensOut: string; minTokensOut: string; decimals: number; priceImpactPct: number };
  /** `baseUnits` is the size rounded down to whole lots of `lotSize` (to the nearest lot for an efficient hedge). */
  short: { baseUnits: string; lotSize: string; markPriceUsd: number; priceLimitUsd: number };
  /** USDC the hedge spends: the spot buy and the margin (an efficient hedge: the swap and the haircut top-up). */
  usdcUnits: string;
  networkFeeLamports: number;
  computeUnitLimit: number;
  bytes: number;
  accounts: number;
  /** Set for an efficient hedge: the spot bought is Phoenix margin for the short (src/lib/efficient-hedge.ts). */
  efficient?: EfficientQuote;
  /** The leverage built, the most this market and margin allow at this size, and where the short is liquidated (price and rise from the mark, 0.18 = 18%). */
  leverage: number;
  maxLeverage: number;
  liquidationPriceUsd: number;
  liquidationRise: number;
};

export type EfficientQuote = {
  /** Margin token symbol ("JitoSOL"). */
  margin: string;
  marginMint: string;
  /** Margin token Jupiter expects to deliver into Phoenix custody, raw units. */
  marginUnits: string;
  /** The fewest it may deliver after slippage, raw units. */
  marginMinUnits: string;
  marginDecimals: number;
  /** Underlying (SOL) per margin token, from its stake pool: the hedge ratio. */
  exchangeRate: number;
  /** Phoenix's haircut on the token as margin, bps. */
  discountBps: number;
  /** USDC deposited for the haircut, raw units. */
  topUpUsdcUnits: string;
  /** Everything the hedge ties up: the swap plus the top-up. */
  capitalUsd: number;
  /** Where the short would be liquidated if the token's oracle went stale (its credit drops to 0); null when unknown. */
  staleLiquidationPriceUsd: number | null;
};

export type HedgeFailureKind =
  | "unavailable"
  | "notActivated"
  | "tooSmall"
  | "funds"
  | "tooLarge"
  | "simulation"
  | "expired"
  | "cap"
  | "leverage"
  | "fundingChanged"
  | "exitLiquidity";

export type HedgeBuild =
  | { ok: true; transaction: string; legs: Leg[]; lastValidBlockHeight: string; expiresAt: number; quote: HedgeQuote }
  | HedgeFailure;

export type HedgeFailure = { ok: false; kind: HedgeFailureKind; message: string };

export const fail = (kind: HedgeFailureKind, message: string): HedgeFailure => ({ ok: false, kind, message });

/** Rounding room when a requested leverage equals a computed maximum (1 ÷ 0.8 = 1.25). */
const LEVERAGE_EPSILON = 1e-6;

export const EFFICIENT_LEVERAGE_MESSAGE =
  "The Efficient hedge already uses about $1,000–1,200 per $1,000. Higher leverage only works on the Standard hedge.";

type HedgeMargin = "usdc" | { discountBps: number; exchangeRate: number };

/** Margin Phoenix credits for a short of `notionalUsd` at `leverage`: USDC size ÷ leverage, or the token after its haircut plus the top-up. */
function creditedMarginUsd(margin: HedgeMargin, notionalUsd: number, leverage: number): number {
  if (margin === "usdc") return notionalUsd / leverage;
  return efficientTopUpUsd(notionalUsd, margin.discountBps, leverage) + notionalUsd * (1 - margin.discountBps / 10_000);
}

/**
 * Refuses leverage Phoenix's live tiers don't allow at this size (kind
 * "leverage"), an efficient hedge above its token's 1 ÷ (1 − discount), and a
 * margin under the tier's initial margin; otherwise the most allowed.
 */
export function leverageAllowed(input: {
  symbol: string;
  leverage: number;
  notionalUsd: number;
  market: PhoenixMarket;
  margin: HedgeMargin;
}): { maxLeverage: number } | HedgeFailure {
  const { symbol, leverage, notionalUsd, market, margin } = input;
  const limits = leverageLimitsFrom({ tiers: market.leverageTiers, maintenanceBps: market.maintenanceBps, lotDecimals: market.lotDecimals, markPriceUsd: market.markPriceUsd });
  if (!limits) return fail("unavailable", `Phoenix isn't publishing ${symbol}'s leverage limits right now.`);
  const tierMax = maxLeverageAt(limits, notionalUsd);
  const tierRefusal = fail("leverage", `Phoenix allows up to ${formatLeverage(tierMax)} on ${symbol} at this size.`);
  if (leverage > tierMax + LEVERAGE_EPSILON) return tierRefusal;
  if (margin !== "usdc" && leverage > efficientMaxLeverage(margin.discountBps) + LEVERAGE_EPSILON) return fail("leverage", EFFICIENT_LEVERAGE_MESSAGE);
  // Initial margin at this tier, with the token's live discount.
  if (creditedMarginUsd(margin, notionalUsd, leverage) + LEVERAGE_EPSILON < notionalUsd / tierMax) return tierRefusal;
  return { maxLeverage: margin === "usdc" ? tierMax : Math.min(tierMax, efficientMaxLeverage(margin.discountBps)) };
}

/** Where a short of `baseUnits` at the mark is liquidated, with the maintenance of its size's tier. */
export function leverageQuote(input: {
  leverage: number;
  maxLeverage: number;
  market: PhoenixMarket;
  margin: HedgeMargin;
  baseUnits: string;
}): Pick<HedgeQuote, "leverage" | "maxLeverage" | "liquidationPriceUsd" | "liquidationRise"> {
  const { market } = input;
  const sizeLots = Math.round(Number(input.baseUnits) * 10 ** market.lotDecimals);
  const top = market.leverageTiers[0]?.maxLeverage ?? 1;
  const maintenanceBps = market.maintenanceBps ?? 10_000;
  const maintenanceFraction = maintenanceMarginFraction(market.leverageTiers, sizeLots, maintenanceBps) ?? maintenanceBps / 10_000 / top;
  const price = liquidationPriceUsd({ margin: input.margin, entryPriceUsd: market.markPriceUsd, leverage: input.leverage, maintenanceFraction });
  return {
    leverage: input.leverage,
    maxLeverage: input.maxLeverage,
    liquidationPriceUsd: price,
    liquidationRise: liquidationRise(price, market.markPriceUsd),
  };
}

/** The simulate step's refusal when Phoenix's limit dropped below the quoted leverage. */
export type LeverageChanged = { ok: false; expired: false; kind: "leverageChanged"; message: string };

/** Re-checks a quoted leverage against Phoenix's limits read again: null while it still holds. */
export function leverageRecheck(input: {
  symbol: string;
  amountUsd: number;
  leverage: number;
  market: PhoenixMarket;
  margin: HedgeMargin;
}): LeverageChanged | null {
  const allowed = leverageAllowed({ symbol: input.symbol, leverage: input.leverage, notionalUsd: input.amountUsd, market: input.market, margin: input.margin });
  if (!("ok" in allowed) || allowed.kind !== "leverage") return null;
  return { ok: false, expired: false, kind: "leverageChanged", message: `Phoenix lowered its limit since this quote. ${allowed.message} Choose a lower leverage.` };
}

/**
 * Refuses a hedge whose funding, read now, no longer pays shorts, or no longer
 * earns back the fees over the hold (kind "fundingChanged"); null while it
 * does. Without `economics` (Earn no longer lists the row) only the first holds.
 */
export function fundingRefusal(input: { symbol: string; hourlyRate: number; economics: HedgeEconomics | null }): HedgeFailure | null {
  const { symbol, hourlyRate, economics } = input;
  const apr = formatPercent(fundingAprFromHourlyRate(hourlyRate), { signed: true });
  if (hourlyRate <= 0) {
    return fail("fundingChanged", `Funding on ${symbol} no longer pays shorts (${apr} a year now), so this hedge would lose money.`);
  }
  if (!economics) return null;
  const { returnOnCapital } = rowReturn({ ...economics, hourlyRate }, economics.holdDays);
  if (returnOnCapital === null || returnOnCapital <= 0) {
    return fail(
      "fundingChanged",
      `At ${symbol}'s funding now (${apr} a year), this hedge no longer earns back its fees over the ${formatInteger(economics.holdDays)}-day hold.`
    );
  }
  return null;
}

/** Refuses a size over MAX_EXIT_LIQUIDITY_SHARE of `token`'s exit liquidity (kind "exitLiquidity"); null while it fits or liquidity is unknown. */
export function exitLiquidityRefusal(input: { token: string; amountUsd: number; liquidityUsd: number | null }): HedgeFailure | null {
  const { token, amountUsd, liquidityUsd } = input;
  if (liquidityUsd === null) return null;
  const limitUsd = exitLiquidityLimitUsd(liquidityUsd, MAX_EXIT_LIQUIDITY_SHARE);
  if (amountUsd <= limitUsd) return null;
  return fail(
    "exitLiquidity",
    `${formatUsd(amountUsd)} is more than ${formatPercent(MAX_EXIT_LIQUIDITY_SHARE, { decimals: 0 })} of the ${formatCompactUsd(liquidityUsd)} in ${token}'s top Solana pools, so selling it later could move the price. Enter ${formatUsd(limitUsd)} or less.`
  );
}

/**
 * The economic re-checks before building, from sources read now: Phoenix's
 * funding (fundingRefusal) and the exit liquidity of `mint` (exitLiquidityRefusal).
 */
export async function executionRecheck(
  input: { symbol: string; mint: string; token: string; amountUsd: number; economics: HedgeEconomics },
  deps: Pick<HedgeDeps, "fundingRate" | "exitLiquidityUsd">
): Promise<HedgeFailure | null> {
  const [hourlyRate, liquidityUsd] = await Promise.all([deps.fundingRate(input.symbol), deps.exitLiquidityUsd(input.mint)]);
  if (hourlyRate === null) return fail("unavailable", `Phoenix isn't reporting ${input.symbol}'s funding right now, so FundFlow can't check this hedge still pays.`);
  return (
    fundingRefusal({ symbol: input.symbol, hourlyRate, economics: input.economics }) ??
    exitLiquidityRefusal({ token: input.token, amountUsd: input.amountUsd, liquidityUsd })
  );
}

/** The simulate step's refusal when Phoenix's funding, read again, no longer pays (fundingRefusal). */
export type FundingChanged = { ok: false; expired: false; kind: "fundingChanged"; message: string };

/** fundingRefusal in the simulate step's shape: null while the hedge still pays. */
export function fundingRecheck(input: { symbol: string; hourlyRate: number; economics: HedgeEconomics | null }): FundingChanged | null {
  const refusal = fundingRefusal(input);
  return refusal && { ok: false, expired: false, kind: "fundingChanged", message: refusal.message };
}

export async function buildHedge(req: HedgeRequest, deps: HedgeDeps): Promise<HedgeBuild> {
  const table = await deps.lookupTable();
  if (!table) return fail("unavailable", "One-click hedges aren't set up yet.");
  if (!(await deps.traderActivated(req.wallet))) return fail("notActivated", "Activate on Phoenix first.");

  const market = await deps.market(req.symbol);
  const { markPriceUsd, lotDecimals } = market;
  const baseUnits = baseUnitsForUsd(req.amountUsd, markPriceUsd, lotDecimals);
  if (baseUnits === "0") {
    const lot = lotSize(lotDecimals);
    return fail(
      "tooSmall",
      `Phoenix's smallest ${req.symbol} short is ${lot} ${req.symbol} (about ${formatUsd(Number(lot) * markPriceUsd)}). Enter a larger size.`
    );
  }
  const allowed = leverageAllowed({ symbol: req.symbol, leverage: req.leverage, notionalUsd: req.amountUsd, market, margin: "usdc" });
  if ("ok" in allowed) return allowed;
  const refusal = await executionRecheck(
    { symbol: req.symbol, mint: req.mint, token: req.symbol, amountUsd: req.amountUsd, economics: req.economics },
    deps
  );
  if (refusal) return refusal;

  // The margin deposited for the short: its size ÷ leverage.
  const spotUnits = usdToUnits(req.amountUsd, USDC_DECIMALS);
  const depositUnits = usdToUnits(req.amountUsd / req.leverage, USDC_DECIMALS);
  const priceLimitUsd = sellPriceLimitUsd(markPriceUsd, HEDGE_SLIPPAGE_BPS);
  const [balances, decimals, phoenix] = await Promise.all([
    deps.balances(req.wallet),
    deps.spotDecimals(req.mint),
    deps.phoenixInstructions({ authority: req.wallet, symbol: req.symbol, baseUnits, priceLimitUsd, depositUnits }),
  ]);

  const built = await buildAtomic({
    wallet: req.wallet,
    table,
    phoenix: async () => phoenix,
    jupiterBuild: (maxAccounts) =>
      deps.jupiterBuild({ inputMint: USDC_MINT, outputMint: req.mint, amountUnits: spotUnits, taker: req.wallet, maxAccounts }),
    shortfalls: (lamportsNeeded) => [
      ...unitsShort(balances.usdcUnits, hedgeUsdcUnits(req.amountUsd, req.leverage), USDC_DECIMALS, "USDC"),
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
      usdcUnits: hedgeUsdcUnits(req.amountUsd, req.leverage).toString(),
      networkFeeLamports: built.networkFeeLamports,
      computeUnitLimit: built.computeUnitLimit,
      bytes: built.bytes,
      accounts: built.accounts,
      ...leverageQuote({ leverage: req.leverage, maxLeverage: allowed.maxLeverage, market, margin: "usdc", baseUnits }),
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
 * route that fits one v0 transaction with the other instructions, enough
 * funds (`shortfalls` gets the lamports the transaction itself needs: fee at
 * the full compute limit, new token accounts, the wallet's minimum balance),
 * a passing simulation, then the compute limit set from what it used.
 *
 * The transaction runs `before`, then the swap, then `phoenix`. `phoenix` gets
 * each Jupiter quote, so instructions sized from the swap's output can follow
 * it; a failure it returns ends the build.
 */
export async function buildAtomic(input: {
  wallet: Address;
  table: Table;
  before?: Instruction[];
  phoenix: (jupiter: JupiterBuild) => Promise<Instruction[] | HedgeFailure>;
  jupiterBuild: (maxAccounts: number) => Promise<unknown>;
  shortfalls: (lamportsForTransaction: bigint) => string[];
  deps: Pick<HedgeDeps, "missingAccounts" | "simulate">;
}): Promise<AtomicBuild | HedgeFailure> {
  const { wallet, table } = input;
  const before = input.before ?? [];
  let parts: Parts | null = null;
  let jupiter: JupiterBuild | null = null;
  let assembled: AssembledHedge | null = null;
  for (const maxAccounts of MAX_ACCOUNTS_STEPS) {
    jupiter = parseJupiterBuild(await input.jupiterBuild(maxAccounts));
    const phoenix = await input.phoenix(jupiter);
    if (!Array.isArray(phoenix)) return phoenix;
    parts = {
      before,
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
  const newAccounts = await deps.missingAccounts(ataCreations([...parts.before, ...parts.swap, ...parts.phoenix]));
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
  before: Instruction[];
  swap: Instruction[];
  phoenix: Instruction[];
  blockhash: Blockhash;
  computeUnitPrice: number;
  lookupTables: Record<Address, Address[]>;
};

const COMPUTE_LEGS = 3;

function assemble(payer: Address, parts: Parts, computeUnitLimit: number, loadedAccountsDataLimit: number): AssembledHedge {
  const { before } = parts;
  const assembled = assembleHedge({
    payer,
    blockhash: parts.blockhash,
    swap: [...before, ...parts.swap],
    phoenix: parts.phoenix,
    computeUnitLimit,
    computeUnitPrice: parts.computeUnitPrice,
    loadedAccountsDataLimit,
    lookupTables: parts.lookupTables,
  });
  if (!assembled.ok || before.length === 0) return assembled;
  // Instructions ahead of the swap: Phoenix's belong to the short leg, the rest (token accounts) to the spot leg.
  const legs = [...assembled.legs];
  legs.splice(COMPUTE_LEGS, before.length, ...before.map((ix): Leg => (ix.programAddress === PHOENIX_PROGRAM ? "short" : "spot")));
  return { ...assembled, legs };
}
