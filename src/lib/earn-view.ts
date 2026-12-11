// Pure helpers behind Earn's view: the example hold, the size input, data
// freshness, risk labels, sorting and each row's dollar figures.
// Every number comes from src/lib/math.ts.
import type { Grade } from "@/lib/grades";
import {
  bpsOfUsd,
  dailyEarnedUsd,
  efficientCapitalUsd,
  formatDecimalDays,
  formatInteger,
  formatUsdFine,
  hedgeReturn,
  holdNetUsd,
  rowReturn,
  standardCapitalUsd,
} from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

// ---------------------------------------------------------------------------
// Hedge types and the example hold

export type HedgeType = "standard" | "efficient";

/**
 * Days every return is worked out over, for both hedge types: an example
 * ("hold 7 days and you'd earn X"), never a filter, a rule or a commitment.
 * Staking yields are measured over their own window (efficient-option.ts STAKING_YIELD_DAYS).
 */
export const EXAMPLE_HOLD_DAYS = 7;

// ---------------------------------------------------------------------------
// Size per leg

export const SIZE_PRESETS = [100, 500, 1_000, 5_000, 10_000] as const;
export const DEFAULT_SIZE_USD = 1_000;
/** The largest size per leg FundFlow builds (the hedge route's limit). */
export const MAX_SIZE_USD = 10_000_000;

export type SizeParse = { ok: true; value: number } | { ok: false; message: string };

/** "$1,000", "1000", "2500.50" → dollars; anything else, zero, or over $10,000,000 → a plain message. */
export function parseSizeUsd(text: string): SizeParse {
  const cleaned = text.trim().replace(/^\$/, "").replace(/[,\s]/g, "");
  if (cleaned === "") return { ok: false, message: "Enter a size in dollars." };
  if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(cleaned)) return { ok: false, message: "Enter a size in dollars, like 1,000." };
  const value = Number(cleaned);
  if (value <= 0) return { ok: false, message: "Enter a size above $0." };
  if (value > MAX_SIZE_USD) return { ok: false, message: "The largest size per leg is $10,000,000." };
  return { ok: true, value };
}

// ---------------------------------------------------------------------------
// Freshness

export type Freshness = "live" | "delayed" | "stale";
export type FreshnessSource = "market" | "quotes" | "history" | "staking";

/** When each source last updated successfully, in ms; null when it has nothing behind the rows (no Turso, no staked token). */
export type SourceFreshness = { market: number; quotes: number | null; history: number | null; staking: number | null };

/** GET /api/earn's body (src/lib/market-data.ts getEarnData). */
export type EarnData = { fetchedAt: number; rows: SpotRow[]; efficientRows: SpotRow[]; freshness: SourceFreshness };

/**
 * How often each source is expected to update:
 * - market: CoinGecko /derivatives (updated every 30 s) with the venues' own funding, cached 30 s;
 * - quotes: the hourly job's $1,000 Jupiter round trips;
 * - history: the hourly job's stored funding hours (an hour is stored once it has passed, so up to 2 h old);
 * - staking: stake-pool rates and 30-day CoinGecko price history, cached 15 min.
 */
export const SOURCE_EXPECTED_MS: Record<FreshnessSource, number> = {
  market: 30_000,
  quotes: 60 * 60_000,
  history: 2 * 60 * 60_000,
  staking: 15 * 60_000,
};

/** Live up to max(60 s, expected), delayed up to max(5 min, 5 × expected), stale after. */
export function freshnessOf(ageMs: number, expectedMs: number): Freshness {
  if (ageMs <= Math.max(60_000, expectedMs)) return "live";
  if (ageMs <= Math.max(5 * 60_000, 5 * expectedMs)) return "delayed";
  return "stale";
}

/** Each source's freshness at `nowMs`; null for a source with nothing behind the rows. */
export function freshnessBySource(freshness: SourceFreshness, nowMs: number): Record<FreshnessSource, Freshness | null> {
  const of = (source: FreshnessSource) => {
    const at = freshness[source];
    return at === null ? null : freshnessOf(nowMs - at, SOURCE_EXPECTED_MS[source]);
  };
  return { market: of("market"), quotes: of("quotes"), history: of("history"), staking: of("staking") };
}

const FRESHNESS_ORDER: readonly Freshness[] = ["live", "delayed", "stale"];

/** The worst of some freshness values (nulls ignored); live when there are none. */
export function worstFreshness(values: readonly (Freshness | null)[]): Freshness {
  return values.reduce<Freshness>((worst, f) => (f !== null && FRESHNESS_ORDER.indexOf(f) > FRESHNESS_ORDER.indexOf(worst) ? f : worst), "live");
}

// ---------------------------------------------------------------------------
// Risk

export type RiskLabel = "Low risk" | "Elevated risk" | "High risk" | "Limited data";

const RISK: Record<Grade, RiskLabel> = { A: "Low risk", B: "Elevated risk", C: "High risk" };

/** The grade in words: A Low risk, B Elevated risk, C High risk; no grade yet (under 7 days of history) Limited data. */
export function riskLabel(row: Pick<SpotRow, "grade">): RiskLabel {
  return row.grade === null ? "Limited data" : RISK[row.grade];
}

/** Lower is less risky: A 0, B 1, C 2, no grade 3. */
export function riskRank(row: Pick<SpotRow, "grade">): number {
  return row.grade === null ? 3 : ["A", "B", "C"].indexOf(row.grade);
}

// ---------------------------------------------------------------------------
// Break-even

/** "3.0 days"; "Not at today's rate" when funding (with staking) earns nothing; "—" without a figure. */
export function breakEvenLabel(row: Pick<SpotRow, "breakEvenDays" | "hourlyRate" | "stakingYield">): string {
  if (row.breakEvenDays !== null) return Number.isFinite(row.breakEvenDays) ? formatDecimalDays(row.breakEvenDays) : "—";
  return dailyEarnedUsd(1, row.hourlyRate, row.stakingYield) <= 0 ? "Not at today's rate" : "—";
}

// ---------------------------------------------------------------------------
// Sorting

export type EarnSortKey = "asset" | "roc" | "funding" | "breakEven" | "risk";
export type SortDir = "asc" | "desc";

/** A row's figure for `key`; null sorts last either way. */
function sortValue(row: SpotRow, key: Exclude<EarnSortKey, "asset">, holdDays: number): number | null {
  switch (key) {
    case "roc":
      return rowReturn(row, holdDays).returnOnCapital;
    case "funding":
      return row.apr;
    case "breakEven":
      return row.breakEvenDays !== null && Number.isFinite(row.breakEvenDays) ? row.breakEvenDays : null;
    case "risk":
      return riskRank(row);
  }
}

const assetName = (row: SpotRow) => `${row.asset.symbol} ${row.margin}`;

/**
 * Rows sorted by `key` (`roc` at `holdDays` and 1×). Rows without a figure
 * (an unreachable break-even) go last in both directions; ties keep a fixed
 * order by row key, so equal rows never swap.
 */
export function sortRows(rows: readonly SpotRow[], key: EarnSortKey, dir: SortDir, holdDays: number): SpotRow[] {
  const sign = dir === "asc" ? 1 : -1;
  const values = new Map(rows.map((r) => [r.key, key === "asset" ? null : sortValue(r, key, holdDays)]));
  return [...rows].sort((a, b) => {
    let primary = 0;
    if (key === "asset") {
      primary = sign * assetName(a).localeCompare(assetName(b), "en", { sensitivity: "base" });
    } else {
      const va = values.get(a.key) ?? null;
      const vb = values.get(b.key) ?? null;
      if (va === null || vb === null) primary = va === vb ? 0 : va === null ? 1 : -1;
      else primary = sign * (va - vb);
    }
    return primary || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  });
}

/** Background refresh order: rows already shown keep their places, new rows go after them, gone rows drop out. */
export function stableOrder<T extends { key: string }>(previousKeys: readonly string[], rows: readonly T[]): T[] {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const kept = previousKeys.flatMap((k) => {
    const row = byKey.get(k);
    return row ? [row] : [];
  });
  const seen = new Set(previousKeys);
  return [...kept, ...rows.filter((r) => !seen.has(r.key))];
}

// ---------------------------------------------------------------------------
// Dollar figures

export type RowEstimates = {
  /** Bought on Jupiter. */
  spotUsd: number;
  /** Sold short on Phoenix. */
  shortUsd: number;
  /** Everything the hedge ties up at this leverage: spot plus USDC margin, or spot plus the haircut top-up. */
  capitalUsd: number;
  /** Funding over the hold at today's rate. */
  fundingUsd: number;
  /** Staking over the hold (0 without staking). */
  stakingUsd: number;
  /** Every cost to open and close. */
  feesUsd: number;
  /** funding + staking − fees over the hold. */
  netUsd: number;
  /** Net yearly return on capital; null without capital or hold. */
  returnOnCapital: number | null;
};

/** A row's figures for a hedge of `sizeUsd` per leg held `holdDays` at `leverage`. */
export function rowEstimates(row: SpotRow, sizeUsd: number, holdDays: number, leverage = 1): RowEstimates {
  const capitalUsd = row.marginOption
    ? efficientCapitalUsd(sizeUsd, row.marginOption.discountBps, leverage)
    : standardCapitalUsd(sizeUsd, leverage);
  const feesUsd = bpsOfUsd(sizeUsd, row.feesBps);
  const projected = hedgeReturn({ amountUsd: sizeUsd, hourlyRate: row.hourlyRate, stakingYield: row.stakingYield, feesUsd, capitalUsd, holdDays });
  return {
    spotUsd: sizeUsd,
    shortUsd: sizeUsd,
    capitalUsd,
    fundingUsd: projected.fundingUsd,
    stakingUsd: projected.stakingUsd,
    feesUsd,
    netUsd: holdNetUsd({ fundingUsd: projected.fundingUsd, stakingUsd: projected.stakingUsd, feesUsd }),
    returnOnCapital: projected.returnOnCapital,
  };
}

/** The figures behind a hold example: rowEstimates' (or the dialog's) over `holdDays`, and the days the fees take to pay back. */
export type HoldExample = Pick<RowEstimates, "fundingUsd" | "stakingUsd" | "feesUsd" | "netUsd"> & { holdDays: number; breakEvenDays: number | null };

/**
 * The example every row and the dialog show, never a promise:
 * "Hold 7 days: earn $10.08 funding · fees $2.55 · net +$7.53 · fees paid back in 1.8 days".
 * Staking shows after funding when there is any; net can be negative.
 * Amounts under $1 keep their first significant digits, so a small hedge never reads "−$0.00".
 */
export function holdExample(x: HoldExample): string {
  const earn = x.stakingUsd > 0 ? `${formatUsdFine(x.fundingUsd)} funding + ${formatUsdFine(x.stakingUsd)} staking` : `${formatUsdFine(x.fundingUsd)} funding`;
  const payback =
    x.breakEvenDays !== null && Number.isFinite(x.breakEvenDays) ? `fees paid back in ${formatDecimalDays(x.breakEvenDays)}` : "fees not paid back at today's rate";
  return `Hold ${formatInteger(x.holdDays)} days: earn ${earn} · fees ${formatUsdFine(x.feesUsd)} · net ${formatUsdFine(x.netUsd, { signed: true })} · ${payback}`;
}
