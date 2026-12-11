// One-click Phoenix hedge in two signatures, each a single-protocol v0
// transaction the wallet signs alone. Opening: buy the coin with USDC on
// Jupiter (buildOpenSpot), then, once that landed, deposit USDC margin on
// Phoenix and short what was actually bought (buildOpenShort). Closing
// (src/lib/hedge-close.ts): buy the short back on Phoenix and withdraw, then
// sell the coin on Jupiter. Everything outside (Jupiter, Phoenix, the RPC,
// FundFlow's records) comes in as `deps`, so the steps run the same on
// recorded responses in tests.
//
// What is revalidated server-side before the wallet opens, never taken from
// Earn's cached table:
// - POST /api/hedge/open/spot (buildOpenSpot):
//   1. no earlier buy on this market still waiting for its short or its sale
//      (kind "unhedged": the wallet finishes or undoes that first);
//   2. the wallet's Phoenix activation;
//   3. Phoenix's market read now: mark price, lot size (the smallest short)
//      and leverage tiers; the leverage against the tier for this size and
//      the 3× ceiling (kind "leverage");
//   4. Phoenix's current funding rate (kind "fundingChanged"): it must still
//      pay shorts. How long the fees take to pay back is never a refusal;
//   5. exit liquidity of the token, pool reserves via CoinGecko at most 10
//      minutes old (kind "exitLiquidity"): the size must stay within
//      MAX_EXIT_LIQUIDITY_SHARE; unknown liquidity is not refused, as on Earn;
//   6. funds for both steps: USDC for the swap plus the margin step 2 deposits
//      (size ÷ leverage, less idle USDC already on Phoenix), SOL for both fees,
//      new token accounts and the wallet's minimum;
//   7. a fresh Jupiter route, direct first (pickRoute), with its slippage
//      minimum (HEDGE_SLIPPAGE_BPS), within HEDGE_TARGET_BYTES, simulated
//      (a pool failing inside the swap: built once more without its DEX), and
//      compute limits set from the simulation.
// - POST /api/hedge/open/short (buildOpenShort): the size from the wallet's
//   oldest recorded buy without a short (the tokens it received), Phoenix's
//   leverage tiers and funding read again, the deposit (needed margin less
//   idle USDC), the short's price limit 1% under the mark, then the same size,
//   funds and simulation checks.
// - POST /api/hedge/simulate, right before signing: Phoenix's leverage limit
//   read again (kind "leverageChanged"), Phoenix's funding read again (kind
//   "fundingChanged"), the transaction's own blockhash checked still valid,
//   and the exact transaction simulated once more.
import { AccountRole, type Address, type Blockhash, type Instruction } from "@solana/kit";

import { MAX_EXIT_LIQUIDITY_SHARE } from "@/lib/hedge-checks";
import type { HedgeOpen } from "@/lib/hedge-records";
import {
  assembleHedge,
  ataCreations,
  computeUnitPriceOf,
  explainSimulation,
  HEDGE_SLIPPAGE_BPS,
  HEDGE_TARGET_BYTES,
  isDirectRoute,
  jupiterLookupTables,
  jupiterSwapInstructions,
  parseJupiterBuild,
  type AssembledHedge,
  type JupiterBuild,
  type Leg,
  type SimulationReason,
  type SimulationResult,
} from "@/lib/hedge-tx";
import {
  baseUnitsForUsd,
  computeUnitLimitFor,
  exitLiquidityLimitUsd,
  formatCompactUsd,
  formatInteger,
  formatLeverage,
  formatPercent,
  formatUnits,
  formatUsd,
  fundingAprFromHourlyRate,
  leverageLimitsFrom,
  liquidationPriceUsd,
  liquidationRise,
  loadedAccountsDataLimitFor,
  lotSize,
  maintenanceMarginFraction,
  MAX_COMPUTE_UNITS,
  MAX_LOADED_ACCOUNTS_DATA_BYTES,
  maxLeverageAt,
  networkFeeLamports,
  perpBaseUnitsFromSpot,
  sellPriceLimitUsd,
  shortfallUnits,
  usdToUnits,
} from "@/lib/math";
import { contractMultiplier } from "@/lib/scan-routes";
import { USDC_MINT } from "@/lib/wallet";

/** How long a preview's quote stands before it's fetched again. Blockhashes last about 60–90 seconds. */
export const QUOTE_TTL_MS = 30_000;
/**
 * Jupiter route sizes to ask for, largest first: the first route that swaps
 * straight from one token to the other (isDirectRoute) and fits
 * HEDGE_TARGET_BYTES is built; with none direct, the first that fits.
 */
export const MAX_ACCOUNTS_STEPS = [20, 16, 12] as const;
/** Rent for a token account (165 bytes) and the minimum a wallet must keep after fees. */
const TOKEN_ACCOUNT_RENT_LAMPORTS = BigInt(2_039_280);
const WALLET_MINIMUM_LAMPORTS = BigInt(890_880);
const USDC_DECIMALS = 6;
export const SOL_DECIMALS = 9;
/** Native SOL's mint as Jupiter and token accounts name it (wrapped SOL). */
export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

export type Table = { address: Address; addresses: Address[] };
export type StepBlockhash = { blockhash: Blockhash; lastValidBlockHeight: bigint };

/** A recorded hedge, as the builders read it (src/lib/hedge-records.ts). */
export type RecordedHedge = Pick<HedgeOpen, "spotMint" | "spotDecimals" | "spotUnits" | "marginUnits" | "shortSize" | "openedAt">;

/** The wallet's recorded hedges on one market, by state; `spotOnly` oldest first. */
export type MarketHedges = { open: RecordedHedge[]; spotOnly: RecordedHedge[]; closing: RecordedHedge[] };

export type HedgeDeps = {
  /** FundFlow's Phoenix lookup table (NEXT_PUBLIC_PHOENIX_LUT), or null when it isn't set up: Phoenix steps are built without it. */
  lookupTable(): Promise<Table | null>;
  traderActivated(wallet: Address): Promise<boolean>;
  /** Phoenix's market read now (leverage tiers included). */
  market(symbol: string): Promise<PhoenixMarket>;
  /** SOL in lamports and USDC (raw units) in the wallet's main USDC account. */
  walletBalances(wallet: Address): Promise<{ lamports: number; usdcUnits: bigint }>;
  /** Raw units of an SPL token the wallet holds. */
  tokenUnits(wallet: Address, mint: string): Promise<bigint>;
  spotDecimals(mint: string): Promise<number>;
  /** FundFlow's records of the wallet's hedges on this market. */
  hedges(wallet: Address, symbol: string): Promise<MarketHedges>;
  /** USDC on Phoenix that none of the wallet's open hedges reserves, raw units; null when Phoenix doesn't say. */
  idleMarginUnits(wallet: Address): Promise<bigint | null>;
  /** The wallet's Phoenix short on this market (cross margin): size in base units, entry, funding received so far. */
  position(wallet: Address, symbol: string): Promise<{ size: number; entryUsd: number; fundingUsd: number } | null>;
  /** Raw Jupiter /build response for `amountUnits` of `inputMint` → `outputMint`, avoiding `excludeDexes` (Jupiter's DEX labels). */
  jupiterBuild(input: {
    inputMint: string;
    outputMint: string;
    amountUnits: bigint;
    taker: Address;
    maxAccounts: number;
    excludeDexes: readonly string[];
  }): Promise<unknown>;
  /** Jupiter's DEX label for a pool program ("Whirlpool"), or null when Jupiter doesn't name it. */
  dexLabel(programId: Address): Promise<string | null>;
  /** Deposit `depositUnits` USDC (none at 0), then a market short of `baseUnits` filling completely at `priceLimitUsd` or better. */
  phoenixShortInstructions(input: { authority: Address; symbol: string; baseUnits: string; priceLimitUsd: number; depositUnits: bigint }): Promise<Instruction[]>;
  /** Reduce-only buy-back of `baseUnits` at `priceLimitUsd` or better, then a fee-free withdrawal of `withdrawUnits` USDC (none at 0). */
  phoenixBuyBackInstructions(input: { authority: Address; symbol: string; baseUnits: string; priceLimitUsd: number; withdrawUnits: bigint }): Promise<Instruction[]>;
  /** A fee-free withdrawal of `withdrawUnits` USDC from Phoenix to the wallet. */
  phoenixWithdrawInstructions(input: { authority: Address; withdrawUnits: bigint }): Promise<Instruction[]>;
  /** A blockhash for a Phoenix step (Jupiter's builds carry their own). */
  latestBlockhash(): Promise<StepBlockhash>;
  /** Priority fee for a Phoenix step writing `accounts`, micro-lamports per compute unit. */
  computeUnitPrice(accounts: Address[]): Promise<number>;
  /** The addresses that don't exist on-chain yet. */
  missingAccounts(addresses: Address[]): Promise<Address[]>;
  simulate(transactionBase64: string): Promise<SimulationResult>;
  /** Phoenix's current funding for the market, fraction per hour, read now; null when Phoenix doesn't report it. */
  fundingRate(symbol: string): Promise<number | null>;
  /** Exit liquidity (USD in the token's top Solana pools); null when unknown. */
  exitLiquidityUsd(mint: string): Promise<number | null>;
  now(): number;
};

/** A Phoenix perp's price, lot, taker fee and live leverage tiers (sizes in base lots, smallest first; maintenance as a share of initial margin, bps). */
export type PhoenixMarket = {
  markPriceUsd: number;
  lotDecimals: number;
  takerFeeRate: number;
  leverageTiers: readonly { maxLeverage: number; maxSizeBaseLots: number }[];
  maintenanceBps: number | null;
};

/** The step a transaction is: the two of opening, the two of closing, or a withdrawal of idle margin. */
export type HedgeStep = "openSpot" | "openShort" | "closeShort" | "closeSpot" | "withdraw";

/** Where a short is liquidated (price, and rise from the mark: 0.18 = 18%); null when Phoenix doesn't publish its maintenance. */
export type Liquidation = { priceUsd: number; rise: number } | null;

/** What every step's preview shows about the transaction itself. */
export type TransactionQuote = { networkFeeLamports: number; computeUnitLimit: number; bytes: number; accounts: number };

/** Raw amounts as strings so they survive JSON. `route`: whether Jupiter swaps straight from one token to the other. */
export type OpenSpotQuote = TransactionQuote & {
  symbol: string;
  mint: string;
  decimals: number;
  usdcInUnits: string;
  tokensOutUnits: string;
  minTokensOutUnits: string;
  route: Route;
  markPriceUsd: number;
  leverage: number;
  /** USDC step 2 is expected to deposit: the margin less idle USDC already on Phoenix. */
  plannedDepositUnits: string;
  liquidation: Liquidation;
};

export type OpenShortQuote = TransactionQuote & {
  symbol: string;
  /** The short, rounded down to whole lots. */
  baseUnits: string;
  markPriceUsd: number;
  priceLimitUsd: number;
  depositUnits: string;
  leverage: number;
  liquidation: Liquidation;
};

export type Route = "direct" | "multiHop";

export type HedgeFailureKind =
  | "unavailable"
  | "notActivated"
  | "unhedged"
  | "tooSmall"
  | "funds"
  | "tooLarge"
  | "simulation"
  | "expired"
  | "leverage"
  | "fundingChanged"
  | "exitLiquidity";

/**
 * A refusal in plain words. A failed simulation (kind "simulation" or
 * "expired") also says why (`reason`) and, when a pool inside the swap failed,
 * Jupiter's label for its DEX (`excludeDex`) to build without next time.
 */
export type HedgeFailure = { ok: false; kind: HedgeFailureKind; message: string; reason?: SimulationReason; excludeDex?: string };

/** One step's unsigned transaction. `quotedAt`: server time (ms) its prices were read (Jupiter's route, or Phoenix's mark). */
export type StepBuild<Q> =
  | { ok: true; transaction: string; legs: Leg[]; lastValidBlockHeight: string; expiresAt: number; quotedAt: number; quote: Q }
  | HedgeFailure;

export const fail = (kind: HedgeFailureKind, message: string): HedgeFailure => ({ ok: false, kind, message });

/** Rounding room when a requested leverage equals a computed maximum. */
const LEVERAGE_EPSILON = 1e-6;

/** Refuses leverage Phoenix's live tiers (or FundFlow's 3×) don't allow at this size (kind "leverage"); otherwise the most allowed. */
export function leverageAllowed(input: { symbol: string; leverage: number; notionalUsd: number; market: PhoenixMarket }): { maxLeverage: number } | HedgeFailure {
  const { symbol, leverage, notionalUsd, market } = input;
  const limits = leverageLimitsFrom({ tiers: market.leverageTiers, maintenanceBps: market.maintenanceBps, lotDecimals: market.lotDecimals, markPriceUsd: market.markPriceUsd });
  if (!limits) return fail("unavailable", `Phoenix isn't publishing ${symbol}'s leverage limits right now.`);
  const maxLeverage = maxLeverageAt(limits, notionalUsd);
  if (leverage > maxLeverage + LEVERAGE_EPSILON) return fail("leverage", `Phoenix allows up to ${formatLeverage(maxLeverage)} on ${symbol} at this size.`);
  return { maxLeverage };
}

/** Where a short of `baseUnits` at the mark with USDC margin of size ÷ `leverage` is liquidated, with the maintenance of its size's tier. */
export function liquidationAt(market: PhoenixMarket, leverage: number, baseUnits: string): Liquidation {
  const { leverageTiers: tiers, maintenanceBps, markPriceUsd } = market;
  if (maintenanceBps === null || tiers.length === 0) return null;
  const sizeLots = Math.round(Number(baseUnits) * 10 ** market.lotDecimals);
  const maintenanceFraction = maintenanceMarginFraction(tiers, sizeLots, maintenanceBps) ?? maintenanceBps / 10_000 / tiers[tiers.length - 1].maxLeverage;
  const priceUsd = liquidationPriceUsd({ margin: "usdc", entryPriceUsd: markPriceUsd, leverage, maintenanceFraction });
  return { priceUsd, rise: liquidationRise(priceUsd, markPriceUsd) };
}

/** The simulate step's refusal when Phoenix's limit dropped below the quoted leverage. */
export type LeverageChanged = { ok: false; expired: false; kind: "leverageChanged"; message: string };

/** Re-checks a quoted leverage against Phoenix's limits read again: null while it still holds. */
export function leverageRecheck(input: { symbol: string; amountUsd: number; leverage: number; market: PhoenixMarket }): LeverageChanged | null {
  const allowed = leverageAllowed({ symbol: input.symbol, leverage: input.leverage, notionalUsd: input.amountUsd, market: input.market });
  if (!("ok" in allowed) || allowed.kind !== "leverage") return null;
  return { ok: false, expired: false, kind: "leverageChanged", message: `Phoenix lowered its limit since this quote. ${allowed.message} Choose a lower leverage.` };
}

/** Refuses a hedge whose funding, read now, no longer pays shorts (kind "fundingChanged"); null while it does. */
export function fundingRefusal(input: { symbol: string; hourlyRate: number }): HedgeFailure | null {
  if (input.hourlyRate > 0) return null;
  const apr = formatPercent(fundingAprFromHourlyRate(input.hourlyRate), { signed: true });
  return fail("fundingChanged", `Funding on ${input.symbol} no longer pays shorts (${apr} a year now), so this hedge would lose money.`);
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

/** Phoenix's funding read now (fundingRefusal); "unavailable" when Phoenix doesn't report it. */
async function fundingCheck(symbol: string, deps: Pick<HedgeDeps, "fundingRate">): Promise<HedgeFailure | null> {
  const hourlyRate = await deps.fundingRate(symbol);
  if (hourlyRate === null) return fail("unavailable", `Phoenix isn't reporting ${symbol}'s funding right now, so FundFlow can't check this hedge still pays.`);
  return fundingRefusal({ symbol, hourlyRate });
}

/** The simulate step's refusal when Phoenix's funding, read again, no longer pays (fundingRefusal). */
export type FundingChanged = { ok: false; expired: false; kind: "fundingChanged"; message: string };

/** fundingRefusal in the simulate step's shape: null while funding still pays shorts. */
export function fundingRecheck(input: { symbol: string; hourlyRate: number }): FundingChanged | null {
  const refusal = fundingRefusal(input);
  return refusal && { ok: false, expired: false, kind: "fundingChanged", message: refusal.message };
}

/** "N more TOKEN" when `have` is short of `need`. */
export function unitsShort(have: bigint, need: bigint, decimals: number, token: string): string[] {
  const short = shortfallUnits(have, need);
  return short > BigInt(0) ? [`${formatUnits(short, decimals)} more ${token}`] : [];
}

/** Raw spot units the records hold in total. */
export const recordedSpotUnits = (hedges: readonly RecordedHedge[]) => hedges.reduce((s, h) => s + BigInt(h.spotUnits), BigInt(0));

/** Refuses a new hedge while an earlier one on the market is half done (kind "unhedged"): bought without a short, or the short closed and the coin not sold. */
export function unhedgedRefusal(symbol: string, hedges: MarketHedges): HedgeFailure | null {
  const waiting = hedges.spotOnly.length > 0 ? hedges.spotOnly : hedges.closing;
  if (waiting.length === 0) return null;
  const held = `${formatUnits(recordedSpotUnits(waiting), waiting[0].spotDecimals)} ${symbol}`;
  return fail(
    "unhedged",
    hedges.spotOnly.length > 0
      ? `You hold ${held} without a short. Short it or sell it back before you start another.`
      : `Your ${symbol} short is closed and you still hold ${held}. Sell it or keep it before you start another.`
  );
}

// ---------------------------------------------------------------------------
// Opening, step 1: buy on Jupiter

/** `excludeDexes`: Jupiter DEX labels the route must avoid (a pool that failed before). */
export type OpenSpotRequest = { wallet: Address; symbol: string; mint: string; amountUsd: number; leverage: number; excludeDexes?: readonly string[] };

export async function buildOpenSpot(req: OpenSpotRequest, deps: HedgeDeps): Promise<StepBuild<OpenSpotQuote>> {
  const { wallet, symbol, mint, amountUsd, leverage } = req;
  const pending = unhedgedRefusal(symbol, await deps.hedges(wallet, symbol));
  if (pending) return pending;
  if (!(await deps.traderActivated(wallet))) return fail("notActivated", "Activate on Phoenix first.");

  const market = await deps.market(symbol);
  const { markPriceUsd, lotDecimals } = market;
  // The short step 2 is expected to open; it is sized then from the tokens actually received.
  const baseUnits = baseUnitsForUsd(amountUsd, markPriceUsd, lotDecimals);
  if (baseUnits === "0") {
    const lot = lotSize(lotDecimals);
    return fail("tooSmall", `Phoenix's smallest ${symbol} short is ${lot} ${symbol} (about ${formatUsd(Number(lot) * markPriceUsd)}). Enter a larger size.`);
  }
  const allowed = leverageAllowed({ symbol, leverage, notionalUsd: amountUsd, market });
  if ("ok" in allowed) return allowed;
  const [funding, liquidityUsd] = await Promise.all([fundingCheck(symbol, deps), deps.exitLiquidityUsd(mint)]);
  const refusal = funding ?? exitLiquidityRefusal({ token: symbol, amountUsd, liquidityUsd });
  if (refusal) return refusal;

  const spotUnits = usdToUnits(amountUsd, USDC_DECIMALS);
  const [balances, decimals, idle] = await Promise.all([deps.walletBalances(wallet), deps.spotDecimals(mint), deps.idleMarginUnits(wallet)]);
  // Step 2's deposit: the short's margin (size ÷ leverage) less idle USDC already on Phoenix.
  const plannedDepositUnits = shortfallUnits(idle ?? BigInt(0), usdToUnits(amountUsd / leverage, USDC_DECIMALS));

  const built = await buildJupiterStep({
    wallet,
    inputMint: USDC_MINT,
    outputMint: mint,
    amountUnits: spotUnits,
    excludeDexes: req.excludeDexes,
    closing: false,
    // Both steps' funds now, so step 2 doesn't fail for lack of them: its deposit and its fee (priced like this one's).
    shortfalls: ({ lamports, feeLamports }) => [
      ...unitsShort(balances.usdcUnits, spotUnits + plannedDepositUnits, USDC_DECIMALS, "USDC"),
      ...unitsShort(BigInt(balances.lamports), lamports + feeLamports, SOL_DECIMALS, "SOL"),
    ],
    deps,
  });
  if (!built.ok) return built;
  const { jupiter } = built;
  return {
    ...stepResult(built, built.quotedAt, deps),
    quote: {
      symbol,
      mint,
      decimals,
      usdcInUnits: jupiter.inAmount.toString(),
      tokensOutUnits: jupiter.outAmount.toString(),
      minTokensOutUnits: jupiter.minOutAmount.toString(),
      route: built.route,
      markPriceUsd,
      leverage,
      plannedDepositUnits: plannedDepositUnits.toString(),
      liquidation: liquidationAt(market, leverage, baseUnits),
      ...transactionQuote(built),
    },
  };
}

// ---------------------------------------------------------------------------
// Opening, step 2: short on Phoenix

export type OpenShortRequest = { wallet: Address; symbol: string; leverage: number };

/**
 * Shorts what the wallet's oldest recorded buy without a short received (in
 * the perp's base units: ÷ the contract multiplier, rounded down to the lot),
 * depositing the margin it needs beyond idle USDC already on Phoenix.
 */
export async function buildOpenShort(req: OpenShortRequest, deps: HedgeDeps): Promise<StepBuild<OpenShortQuote>> {
  const { wallet, symbol, leverage } = req;
  const [spot] = (await deps.hedges(wallet, symbol)).spotOnly;
  if (!spot) return fail("unavailable", `There's no ${symbol} bought without a short to hedge.`);

  const market = await deps.market(symbol);
  const quotedAt = deps.now();
  const { markPriceUsd, lotDecimals } = market;
  const baseUnits = perpBaseUnitsFromSpot({
    spotUnits: BigInt(spot.spotUnits),
    spotDecimals: spot.spotDecimals,
    multiplier: contractMultiplier(symbol),
    lotDecimals,
  });
  if (baseUnits === "0") {
    return fail("tooSmall", `Phoenix's smallest ${symbol} short is ${lotSize(lotDecimals)} ${symbol}, more than the coin you bought. Sell it back to USDC instead.`);
  }
  const notionalUsd = Number(baseUnits) * markPriceUsd;
  const allowed = leverageAllowed({ symbol, leverage, notionalUsd, market });
  if ("ok" in allowed) return allowed;
  const funding = await fundingCheck(symbol, deps);
  if (funding) return funding;

  const [balances, idle] = await Promise.all([deps.walletBalances(wallet), deps.idleMarginUnits(wallet)]);
  const depositUnits = shortfallUnits(idle ?? BigInt(0), usdToUnits(notionalUsd / leverage, USDC_DECIMALS));
  const priceLimitUsd = sellPriceLimitUsd(markPriceUsd, HEDGE_SLIPPAGE_BPS);
  const instructions = await deps.phoenixShortInstructions({ authority: wallet, symbol, baseUnits, priceLimitUsd, depositUnits });
  const built = await buildPhoenixStep({
    wallet,
    instructions,
    closing: false,
    shortfalls: ({ lamports }) => [
      ...unitsShort(balances.usdcUnits, depositUnits, USDC_DECIMALS, "USDC"),
      ...unitsShort(BigInt(balances.lamports), lamports, SOL_DECIMALS, "SOL"),
    ],
    deps,
  });
  if (!built.ok) return built;
  return {
    ...stepResult(built, quotedAt, deps),
    quote: {
      symbol,
      baseUnits,
      markPriceUsd,
      priceLimitUsd,
      depositUnits: depositUnits.toString(),
      leverage,
      liquidation: liquidationAt(market, leverage, baseUnits),
      ...transactionQuote(built),
    },
  };
}

// ---------------------------------------------------------------------------
// Shared: one step's transaction, checked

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

/**
 * Lamports a step's transaction needs from the wallet: `lamports` = its fee at
 * the full compute limit + new token accounts + the wallet's minimum balance;
 * `feeLamports` = that fee alone.
 */
export type LamportsNeeded = { lamports: bigint; feeLamports: bigint };

type StepDeps = Pick<HedgeDeps, "missingAccounts" | "simulate" | "dexLabel">;

/** The step's response from a checked build: expiry QUOTE_TTL_MS from now. */
export function stepResult(built: CheckedBuild, quotedAt: number, deps: Pick<HedgeDeps, "now">) {
  return {
    ok: true as const,
    transaction: built.transaction,
    legs: built.legs,
    lastValidBlockHeight: built.lastValidBlockHeight.toString(),
    expiresAt: deps.now() + QUOTE_TTL_MS,
    quotedAt,
  };
}

export const transactionQuote = (built: CheckedBuild): TransactionQuote => ({
  networkFeeLamports: built.networkFeeLamports,
  computeUnitLimit: built.computeUnitLimit,
  bytes: built.bytes,
  accounts: built.accounts,
});

/** `quotedAt`: when the Jupiter route in the transaction was fetched (deps.now()). */
export type JupiterStep = CheckedBuild & { jupiter: JupiterBuild; route: Route; quotedAt: number };

/**
 * A Jupiter swap as one transaction, with every check: a route that fits
 * HEDGE_TARGET_BYTES (pickRoute: direct first), enough funds (`shortfalls`),
 * a passing simulation, then limits from what it used. Every route avoids
 * `excludeDexes`; when a pool inside the swap fails the simulation, the build
 * runs once more without that pool's DEX, and only a second failure is
 * returned (with `excludeDex`). `closing`: the swap sells a hedge's coin (explainSimulation).
 */
export async function buildJupiterStep(input: {
  wallet: Address;
  inputMint: string;
  outputMint: string;
  amountUnits: bigint;
  excludeDexes?: readonly string[];
  closing: boolean;
  shortfalls: (needed: LamportsNeeded) => string[];
  deps: StepDeps & Pick<HedgeDeps, "jupiterBuild" | "now">;
}): Promise<JupiterStep | HedgeFailure> {
  const excluded = input.excludeDexes ?? [];
  const first = await jupiterStepWithout(input, excluded);
  if (first.ok || first.reason !== "routeFailed" || !first.excludeDex || excluded.includes(first.excludeDex)) return first;
  return jupiterStepWithout(input, [...excluded, first.excludeDex]);
}

async function jupiterStepWithout(input: Parameters<typeof buildJupiterStep>[0], excludeDexes: readonly string[]): Promise<JupiterStep | HedgeFailure> {
  const { wallet, deps } = input;
  const build = (maxAccounts: number) =>
    deps.jupiterBuild({ inputMint: input.inputMint, outputMint: input.outputMint, amountUnits: input.amountUnits, taker: wallet, maxAccounts, excludeDexes });
  const picked = await pickRoute(wallet, input.inputMint, input.outputMint, build, deps);
  if (!picked.ok) return picked;
  const checked = await check(wallet, picked.parts, picked.assembled, input.shortfalls, input.closing, deps);
  return checked.ok ? { ...checked, jupiter: picked.jupiter, route: picked.route, quotedAt: picked.quotedAt } : checked;
}

/**
 * Jupiter's route for the swap: asks at each MAX_ACCOUNTS_STEPS size and takes
 * the first direct route (isDirectRoute) that fits HEDGE_TARGET_BYTES; when
 * none is direct, the first that fits. Refuses (kind "tooLarge") when none fits.
 */
async function pickRoute(
  wallet: Address,
  inputMint: string,
  outputMint: string,
  jupiterBuild: (maxAccounts: number) => Promise<unknown>,
  deps: Pick<HedgeDeps, "now">
): Promise<{ ok: true; parts: Parts; jupiter: JupiterBuild; assembled: AssembledHedge; quotedAt: number; route: Route } | HedgeFailure> {
  type Picked = { ok: true; parts: Parts; jupiter: JupiterBuild; assembled: AssembledHedge; quotedAt: number; route: Route };
  let multiHop: Picked | null = null;
  let smallest: number | null = null;
  let refusal: string | null = null;
  for (const maxAccounts of MAX_ACCOUNTS_STEPS) {
    const json = await jupiterBuild(maxAccounts);
    const quotedAt = deps.now();
    const jupiter = parseJupiterBuild(json);
    const parts: Parts = {
      swap: jupiterSwapInstructions(jupiter),
      phoenix: [],
      blockhash: jupiter.blockhash,
      computeUnitPrice: computeUnitPriceOf(jupiter),
      lookupTables: jupiterLookupTables(jupiter),
    };
    // The compute budget's values don't change its size, so this is the final transaction's size.
    const assembled = assemble(wallet, parts, MAX_COMPUTE_UNITS, MAX_LOADED_ACCOUNTS_DATA_BYTES);
    if (assembled.ok && assembled.bytes <= HEDGE_TARGET_BYTES) {
      const direct = isDirectRoute(jupiter, inputMint, outputMint);
      const picked: Picked = { ok: true, parts, jupiter, assembled, quotedAt, route: direct ? "direct" : "multiHop" };
      if (direct) return picked;
      multiHop ??= picked;
      continue;
    }
    if (assembled.ok) smallest = Math.min(smallest ?? assembled.bytes, assembled.bytes);
    else refusal = assembled.message;
  }
  if (multiHop) return multiHop;
  return fail(
    "tooLarge",
    smallest !== null
      ? `No swap route leaves room in the transaction for your wallet's safety checks (${formatInteger(smallest)} of ${formatInteger(HEDGE_TARGET_BYTES)} bytes).`
      : (refusal ?? "No swap route fits a Solana transaction.")
  );
}

/**
 * Phoenix instructions as one transaction, with every check: within
 * HEDGE_TARGET_BYTES (FundFlow's lookup table when set up), enough funds
 * (`shortfalls`), a passing simulation, then limits from what it used. The
 * priority fee is what recently landed writing the same accounts.
 * `closing`: it closes a hedge or withdraws (explainSimulation).
 */
export async function buildPhoenixStep(input: {
  wallet: Address;
  instructions: Instruction[];
  closing: boolean;
  shortfalls: (needed: LamportsNeeded) => string[];
  deps: StepDeps & Pick<HedgeDeps, "lookupTable" | "latestBlockhash" | "computeUnitPrice">;
}): Promise<CheckedBuild | HedgeFailure> {
  const { wallet, instructions, deps } = input;
  const [table, blockhash, computeUnitPrice] = await Promise.all([deps.lookupTable(), deps.latestBlockhash(), deps.computeUnitPrice(writableAccounts(instructions))]);
  const parts: Parts = {
    swap: [],
    phoenix: instructions,
    blockhash,
    computeUnitPrice,
    lookupTables: table ? { [table.address]: table.addresses } : {},
  };
  const assembled = assemble(wallet, parts, MAX_COMPUTE_UNITS, MAX_LOADED_ACCOUNTS_DATA_BYTES);
  if (assembled.ok && assembled.bytes > HEDGE_TARGET_BYTES) {
    return fail(
      "tooLarge",
      `The transaction leaves no room for your wallet's safety checks (${formatInteger(assembled.bytes)} of ${formatInteger(HEDGE_TARGET_BYTES)} bytes).`
    );
  }
  return check(wallet, parts, assembled, input.shortfalls, input.closing, deps);
}

/** Writable accounts besides signers: what the priority fee competes for. getRecentPrioritizationFees takes up to 128. */
function writableAccounts(instructions: readonly Instruction[]): Address[] {
  const accounts = new Set<Address>();
  for (const ix of instructions) for (const a of ix.accounts ?? []) if (a.role === AccountRole.WRITABLE) accounts.add(a.address);
  return [...accounts].slice(0, 128);
}

/** Funds (before simulating: the simulation's fee is priced at the full compute limit), the simulation, then the final limits. */
async function check(
  wallet: Address,
  parts: Parts,
  assembled: AssembledHedge,
  shortfalls: (needed: LamportsNeeded) => string[],
  closing: boolean,
  deps: StepDeps
): Promise<CheckedBuild | HedgeFailure> {
  if (!assembled.ok) return fail("tooLarge", assembled.message);
  const price = parts.computeUnitPrice;
  const newAccounts = await deps.missingAccounts(ataCreations([...parts.swap, ...parts.phoenix]));
  const feeLamports = BigInt(networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: price, computeUnitLimit: MAX_COMPUTE_UNITS }));
  const lamports = feeLamports + BigInt(newAccounts.length) * TOKEN_ACCOUNT_RENT_LAMPORTS + WALLET_MINIMUM_LAMPORTS;
  const short = shortfalls({ lamports, feeLamports });
  if (short.length) return fail("funds", `You need ${short.join(" and ")}.`);

  const verdict = explainSimulation(await deps.simulate(assembled.transaction), assembled.legs, { closing });
  if (!verdict.ok) {
    const excludeDex = verdict.failedProgram ? await deps.dexLabel(verdict.failedProgram) : null;
    return { ...fail(verdict.expired ? "expired" : "simulation", verdict.message), reason: verdict.reason, ...(excludeDex ? { excludeDex } : {}) };
  }

  // Compute and loaded account data: 15% over the simulation. The price is Jupiter's for a swap, recent fees for Phoenix.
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
  blockhash: StepBlockhash;
  computeUnitPrice: number;
  lookupTables: Record<Address, Address[]>;
};

function assemble(payer: Address, parts: Parts, computeUnitLimit: number, loadedAccountsDataLimit: number): AssembledHedge {
  return assembleHedge({ payer, ...parts, computeUnitLimit, loadedAccountsDataLimit });
}
