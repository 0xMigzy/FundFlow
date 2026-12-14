// The checks Earn's "Review hedge" runs before the signing dialog opens: the
// CoinGecko market checks on a fresh /api/earn row, then the execution checks
// on a fresh Jupiter quote, the wallet's balances and Phoenix's limits. Pure:
// every figure comes from src/lib/math.ts; the components fetch the inputs.
import type { Freshness, FreshnessSource } from "@/lib/earn-view";
import { fundingAprOf } from "@/lib/earn-view";
import { LIQUIDITY_MIN_OPEN_INTEREST_USD, LIQUIDITY_MIN_VOLUME_24H_USD } from "@/lib/grades";
import { MAX_BASIS_DAYS } from "@/lib/hedge-checks";
import {
  basisFundingDays,
  formatCompactUsd,
  formatDecimalDays,
  formatLeverage,
  formatPercent,
  formatTokenAmount,
  formatTokenUsd,
  formatUsd,
  fundingAprFromHourlyRate,
  priceDifference,
  sumTokenUnits,
  tokenPriceUsd,
  usdcMarginUsd,
  walletUsdcNeededUsd,
} from "@/lib/math";
import { SPOT_PRICE_MAX_DEVIATION, type SpotRow } from "@/lib/scanner-model";

export type CheckStatus = "pending" | "checking" | "passed" | "warning" | "failed" | "unavailable";

export type ReviewCheck = {
  key: string;
  label: string;
  status: CheckStatus;
  /** One line on what was found, or why there's nothing to show. */
  detail: string;
};

/** A quote this young is current: the signing dialog's own quotes live this long (hedge.ts QUOTE_TTL_MS). */
export const QUOTE_FRESH_MS = 30_000;
/** A quote older than this no longer describes the market: review again. */
export const QUOTE_MAX_AGE_MS = 2 * 60_000;

// ---------------------------------------------------------------------------
// CoinGecko market checks

/** A CoinGecko check line (components/scanner/check-list.ts CheckLine). */
export type MarketCheckLine = { key: string; label: string; state: "pass" | "warn" | "none"; detail: string };

export type MarketReviewInput = {
  /** The fresh /api/earn request: in flight, answered, or failed (the last good data is checked instead). */
  fetch: "checking" | "ready" | "error";
  /** The market in the data checked; null once it's no longer listed. */
  row: Pick<SpotRow, "avgHourlyRate" | "hourlyRate" | "flags" | "openInterestUsd" | "volume24hUsd" | "asset"> | null;
  /** The CoinGecko checks at this size (earn/figures.ts checkLinesFor). */
  lines: readonly MarketCheckLine[];
  /** Each source's freshness (earn-view.ts freshnessBySource). */
  freshness: Record<FreshnessSource, Freshness | null>;
};

const LINE_STATUS: Record<MarketCheckLine["state"], CheckStatus> = { pass: "passed", warn: "warning", none: "unavailable" };

function fundingCheck(row: NonNullable<MarketReviewInput["row"]>): ReviewCheck {
  const average = formatPercent(fundingAprOf(row));
  const now = formatPercent(fundingAprFromHourlyRate(row.hourlyRate));
  const label = "Funding pays the short";
  if (row.avgHourlyRate <= 0) {
    return { key: "funding", label, status: "failed", detail: `The 7-day average is ${average} APR: the short would pay funding.` };
  }
  if (row.hourlyRate < 0) {
    return { key: "funding", label, status: "warning", detail: `${average} APR on the 7-day average, but ${now} now: shorts are paying this hour.` };
  }
  if (row.flags.includes("fundingFlipped")) {
    return { key: "funding", label, status: "warning", detail: `${average} APR on the 7-day average; funding changed direction in the last day.` };
  }
  return { key: "funding", label, status: "passed", detail: `${average} APR on the 7-day average, ${now} now.` };
}

function floorCheck(key: string, label: string, valueUsd: number, minUsd: number): ReviewCheck {
  return valueUsd >= minUsd
    ? { key, label, status: "passed", detail: `${formatCompactUsd(valueUsd)} on Phoenix (FundFlow looks for ${formatCompactUsd(minUsd)}).` }
    : {
        key,
        label,
        status: "warning",
        detail: `${formatCompactUsd(valueUsd)} on Phoenix, under the ${formatCompactUsd(minUsd)} FundFlow looks for: getting out can cost more.`,
      };
}

const FRESHNESS_WORD: Record<Freshness, string> = { live: "live", delayed: "delayed", stale: "out of date" };

function freshnessCheck(freshness: MarketReviewInput["freshness"], fetchFailed: boolean): ReviewCheck {
  const label = "Data freshness";
  const lead = fetchFailed ? "Couldn't refresh just now. " : "";
  const market = freshness.market;
  if (market === null) return { key: "freshness", label, status: "unavailable", detail: `${lead}No timestamp for Phoenix's market data.` };
  const others = (["quotes", "history"] as const).filter((s) => freshness[s] === "stale");
  const otherText = others.length === 0 ? "" : ` Stored ${others.join(" and ")} are out of date.`;
  if (market === "stale") return { key: "freshness", label, status: "failed", detail: `${lead}Phoenix's market data is out of date; refresh before signing.${otherText}` };
  const status: CheckStatus = market === "delayed" || others.length > 0 || fetchFailed ? "warning" : "passed";
  return { key: "freshness", label, status, detail: `${lead}Phoenix's market data is ${FRESHNESS_WORD[market]}.${otherText}` };
}

/** The market checks, from the fresh /api/earn row (or, while it loads, every one Checking). */
export function marketReviewChecks(input: MarketReviewInput): ReviewCheck[] {
  const { row } = input;
  if (input.fetch === "checking") {
    const keys: [string, string][] = [
      ["funding", "Funding pays the short"],
      ...input.lines.map((l): [string, string] => [l.key, l.label]),
      ["openInterest", "Open interest"],
      ["volume", "24h volume"],
      ["freshness", "Data freshness"],
    ];
    return keys.map(([key, label]) => ({ key, label, status: "checking", detail: "Fetching fresh market data…" }));
  }
  if (!row) return [{ key: "listed", label: "Market listed", status: "failed", detail: "FundFlow no longer lists this market with a Jupiter spot token." }];
  const checks: ReviewCheck[] = [
    fundingCheck(row),
    ...input.lines.map((l) => ({ key: l.key, label: l.label, status: LINE_STATUS[l.state], detail: l.detail })),
    floorCheck("openInterest", "Open interest", row.openInterestUsd, LIQUIDITY_MIN_OPEN_INTEREST_USD),
    floorCheck("volume", "24h volume", row.volume24hUsd, LIQUIDITY_MIN_VOLUME_24H_USD),
  ];
  if (row.asset.kind === "rwa") {
    checks.push(
      row.flags.includes("marketClosed")
        ? { key: "hours", label: "Stock market hours", status: "warning", detail: "US market closed: the price can jump when trading opens." }
        : { key: "hours", label: "Stock market hours", status: "passed", detail: "US market open." }
    );
  }
  checks.push(freshnessCheck(input.freshness, input.fetch === "error"));
  return checks;
}

// ---------------------------------------------------------------------------
// Execution checks

export type Loadable<T> = { status: "idle" } | { status: "checking" } | { status: "error" } | ({ status: "ready" } & T);

export type ExecutionReviewInput = {
  nowMs: number;
  symbol: string;
  amountUsd: number;
  leverage: number;
  /** Phoenix's limit at this size, at most FundFlow's 3× (hedge-plan.ts marketMax). */
  marketMax: number;
  /** Phoenix publishes leverage tiers for this market. */
  limitsKnown: boolean;
  markPriceUsd: number | null;
  hourlyRate: number;
  wallet: boolean;
  activation: "disconnected" | "checking" | "activated" | "inactive" | "unknown";
  /** /api/quote at this size: `tokensOut` raw units, `priceImpactPct` a fraction, `quotedAt` ms. */
  quote: Loadable<{ priceImpactPct: number | null; tokensOut: string; decimals: number; quotedAt: number }>;
  balances: Loadable<{ usdc: number; sol: number }>;
  /** Free USDC already on Phoenix; null when Phoenix doesn't report it. */
  collateral: Loadable<{ idleMarginUsd: number | null }>;
  /** The swap's and the short's slippage tolerance (hedge-tx.ts HEDGE_SLIPPAGE_BPS). */
  slippageBps: number;
};

const WAITS_FOR_WALLET = "Runs once a wallet is connected.";

function walletCheck(input: ExecutionReviewInput): ReviewCheck {
  return input.wallet
    ? { key: "wallet", label: "Wallet connected", status: "passed", detail: "Your wallet signs one transaction for both legs." }
    : { key: "wallet", label: "Wallet connected", status: "failed", detail: "Connect a wallet to sign." };
}

function activationCheck(activation: ExecutionReviewInput["activation"]): ReviewCheck {
  const label = "Phoenix account";
  switch (activation) {
    case "disconnected":
      return { key: "activation", label, status: "pending", detail: WAITS_FOR_WALLET };
    case "checking":
      return { key: "activation", label, status: "checking", detail: "Asking Phoenix…" };
    case "activated":
      return { key: "activation", label, status: "passed", detail: "Phoenix has activated this wallet." };
    case "inactive":
      return { key: "activation", label, status: "failed", detail: "Activate this wallet on Phoenix before opening a short." };
    case "unknown":
      return { key: "activation", label, status: "warning", detail: "Phoenix didn't answer. FundFlow checks again when it builds the transaction." };
  }
}

function quoteAgeText(ageMs: number): string {
  return `${Math.max(0, Math.round(ageMs / 1000))}s`;
}

function quoteChecks(input: ExecutionReviewInput): ReviewCheck[] {
  const { quote, symbol, amountUsd } = input;
  const tolerance = input.slippageBps / 10_000;
  const labels = { quote: "Jupiter quote", impact: "Price impact vs slippage", liquidity: "Spot liquidity", size: "Position quantities", basis: "Price basis" };
  if (quote.status !== "ready") {
    const status: CheckStatus = quote.status === "error" ? "failed" : quote.status === "idle" ? "pending" : "checking";
    const after: CheckStatus = quote.status === "error" ? "unavailable" : status;
    const detail = quote.status === "error" ? "Jupiter isn't quoting this size right now." : "Getting a live quote at this size…";
    const afterDetail = quote.status === "error" ? "Needs a Jupiter quote." : detail;
    return [
      { key: "quote", label: labels.quote, status, detail },
      { key: "impact", label: labels.impact, status: after, detail: afterDetail },
      { key: "liquidity", label: labels.liquidity, status: after, detail: afterDetail },
      { key: "size", label: labels.size, status: after, detail: afterDetail },
      { key: "basis", label: labels.basis, status: after, detail: afterDetail },
    ];
  }

  const tokens = sumTokenUnits([quote.tokensOut], quote.decimals);
  const ageMs = input.nowMs - quote.quotedAt;
  const quoteCheck: ReviewCheck =
    ageMs > QUOTE_MAX_AGE_MS
      ? { key: "quote", label: labels.quote, status: "failed", detail: `Quoted ${quoteAgeText(ageMs)} ago: too old. Review again for a fresh one.` }
      : ageMs > QUOTE_FRESH_MS
        ? { key: "quote", label: labels.quote, status: "warning", detail: `Quoted ${quoteAgeText(ageMs)} ago. Signing gets a fresh quote.` }
        : { key: "quote", label: labels.quote, status: "passed", detail: `Quoted ${quoteAgeText(ageMs)} ago for ${formatUsd(amountUsd)}.` };

  const toleranceText = formatPercent(tolerance, { decimals: 2 });
  const impact = quote.priceImpactPct;
  const impactCheck: ReviewCheck =
    impact === null
      ? { key: "impact", label: labels.impact, status: "unavailable", detail: `Jupiter gave no price impact. The swap fails if the price slips more than ${toleranceText}.` }
      : impact >= tolerance
        ? { key: "impact", label: labels.impact, status: "failed", detail: `${formatPercent(impact, { decimals: 2 })} impact reaches the ${toleranceText} tolerance: the swap would fail. Try a smaller size.` }
        : impact >= tolerance / 2
          ? { key: "impact", label: labels.impact, status: "warning", detail: `${formatPercent(impact, { decimals: 2 })} impact, over half the ${toleranceText} tolerance.` }
          : { key: "impact", label: labels.impact, status: "passed", detail: `${formatPercent(impact, { decimals: 2 })} impact, within the ${toleranceText} tolerance.` };

  const amount = formatTokenUsd(tokens, symbol, amountUsd);
  const filled = tokens > 0;
  const liquidityCheck: ReviewCheck = filled
    ? { key: "liquidity", label: labels.liquidity, status: "passed", detail: `Jupiter can fill the whole ${formatUsd(amountUsd)} buy.` }
    : { key: "liquidity", label: labels.liquidity, status: "failed", detail: `Jupiter's route returns no ${symbol} for ${formatUsd(amountUsd)}.` };
  const sizeCheck: ReviewCheck = filled
    ? {
        key: "size",
        label: labels.size,
        status: "passed",
        detail: `Short ≈ ${amount} on Phoenix, rounded down to whole lots. The buy is the same dollar size as the short.`,
      }
    : { key: "size", label: labels.size, status: "unavailable", detail: "Needs a quote that fills." };

  const spotUsd = tokenPriceUsd(amountUsd, quote.tokensOut, quote.decimals);
  let basisCheck: ReviewCheck;
  if (spotUsd === null || input.markPriceUsd === null) {
    basisCheck = { key: "basis", label: labels.basis, status: "unavailable", detail: "Needs both Jupiter's price and Phoenix's mark." };
  } else {
    const basis = priceDifference(input.markPriceUsd, spotUsd);
    const days = basisFundingDays(basis, input.hourlyRate);
    const prices = `Phoenix ${formatUsd(input.markPriceUsd)} vs Jupiter ${formatUsd(spotUsd)} (${formatPercent(basis, { signed: true, decimals: 2 })})`;
    basisCheck =
      Math.abs(basis) > SPOT_PRICE_MAX_DEVIATION
        ? { key: "basis", label: labels.basis, status: "failed", detail: `${prices}: too far apart to hedge.` }
        : basis < 0 && (days === null || days > MAX_BASIS_DAYS)
          ? {
              key: "basis",
              label: labels.basis,
              status: "warning",
              detail: `${prices}: the short starts below spot${days === null ? "" : `, a gap worth ≈ ${formatDecimalDays(days)} of funding`}.`,
            }
          : { key: "basis", label: labels.basis, status: "passed", detail: `${prices}.` };
  }
  return [quoteCheck, impactCheck, liquidityCheck, sizeCheck, basisCheck];
}

function fundsChecks(input: ExecutionReviewInput): ReviewCheck[] {
  const { balances, collateral } = input;
  const usdcLabel = "USDC for spot + margin";
  const solLabel = "SOL for network fees";
  if (!input.wallet || balances.status === "idle") {
    return [
      { key: "usdc", label: usdcLabel, status: "pending", detail: WAITS_FOR_WALLET },
      { key: "sol", label: solLabel, status: "pending", detail: WAITS_FOR_WALLET },
    ];
  }
  if (balances.status === "error") {
    const detail = "Couldn't read the wallet's balances.";
    return [
      { key: "usdc", label: usdcLabel, status: "unavailable", detail },
      { key: "sol", label: solLabel, status: "unavailable", detail },
    ];
  }
  const sol: ReviewCheck =
    balances.status === "checking"
      ? { key: "sol", label: solLabel, status: "checking", detail: "Reading your wallet…" }
      : balances.sol > 0
        ? { key: "sol", label: solLabel, status: "passed", detail: `${formatTokenAmount(balances.sol, 4)} SOL in the wallet.` }
        : { key: "sol", label: solLabel, status: "failed", detail: "The wallet has no SOL to pay Solana's network fees." };
  if (balances.status === "checking" || collateral.status === "checking" || collateral.status === "idle") {
    return [{ key: "usdc", label: usdcLabel, status: "checking", detail: "Reading your wallet and Phoenix collateral…" }, sol];
  }
  const idle = collateral.status === "ready" ? collateral.idleMarginUsd : null;
  const marginUsd = usdcMarginUsd(input.amountUsd, input.leverage);
  const neededUsd = walletUsdcNeededUsd(input.amountUsd, marginUsd, idle);
  const covered = idle === null ? (collateral.status === "error" ? " Free Phoenix collateral is unknown, so this counts the full margin." : "") : ` ${formatUsd(Math.min(idle, marginUsd))} of the margin comes from free Phoenix collateral.`;
  const parts = `Needs ${formatUsd(neededUsd)}: ${formatUsd(input.amountUsd)} spot + ${formatUsd(marginUsd)} margin.${covered}`;
  const usdc: ReviewCheck =
    balances.usdc < neededUsd
      ? { key: "usdc", label: usdcLabel, status: "failed", detail: `${parts} The wallet has ${formatUsd(balances.usdc)}.` }
      : { key: "usdc", label: usdcLabel, status: "passed", detail: `${parts} The wallet has ${formatUsd(balances.usdc)}.` };
  return [usdc, sol];
}

function leverageCheck(input: ExecutionReviewInput): ReviewCheck {
  const label = "Leverage limit";
  const lev = formatLeverage(input.leverage);
  if (input.leverage > input.marketMax) {
    return { key: "leverage", label, status: "failed", detail: `${lev} is over the ${formatLeverage(input.marketMax)} Phoenix allows at this size.` };
  }
  if (!input.limitsKnown) {
    return { key: "leverage", label, status: "warning", detail: `${lev}. Phoenix doesn't publish this market's limits, so FundFlow checks when it builds the transaction.` };
  }
  return { key: "leverage", label, status: "passed", detail: `${lev}, within the ${formatLeverage(input.marketMax)} allowed at this size.` };
}

export const BUILD_CHECK: ReviewCheck = {
  key: "build",
  label: "Final transaction",
  status: "pending",
  detail: "Rebuilt with a fresh quote and tested right before your wallet opens.",
};

/** The execution checks (Jupiter, Phoenix, Solana); building and simulating stays Pending until the signing dialog does it. */
export function executionReviewChecks(input: ExecutionReviewInput): ReviewCheck[] {
  return [walletCheck(input), activationCheck(input.activation), ...quoteChecks(input), ...fundsChecks(input), leverageCheck(input), BUILD_CHECK];
}

// ---------------------------------------------------------------------------
// The verdict

export type ReviewVerdict =
  | { state: "blocked"; failed: ReviewCheck[] }
  | { state: "checking" }
  | { state: "acknowledge"; warnings: ReviewCheck[] }
  | { state: "clear" };

/**
 * What the checks allow: any failure blocks; otherwise wait while one is
 * Checking; warnings and missing data need an explicit acknowledgement;
 * Pending checks run later (the build) and don't hold the review.
 */
export function reviewVerdict(checks: readonly ReviewCheck[]): ReviewVerdict {
  const failed = checks.filter((c) => c.status === "failed");
  if (failed.length > 0) return { state: "blocked", failed };
  if (checks.some((c) => c.status === "checking")) return { state: "checking" };
  const warnings = checks.filter((c) => c.status === "warning" || c.status === "unavailable");
  return warnings.length > 0 ? { state: "acknowledge", warnings } : { state: "clear" };
}
