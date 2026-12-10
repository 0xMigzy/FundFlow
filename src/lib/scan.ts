// Pure functions behind Scan: every Phoenix perp, one row each, whether or not
// it can be hedged. Hedgeable markets (Earn's rows) keep Earn's grade; the rest
// are graded from the same market data. src/lib/scan-data.ts loads the inputs.
import type { Benchmark } from "@/lib/benchmark";
import { gradeMarket, LIQUIDITY_MIN_OPEN_INTEREST_USD, LIQUIDITY_MIN_VOLUME_24H_USD, type FailedCheck, type Grade } from "@/lib/grades";
import { checkFacts, failedChecks, hedgeChecks, NO_CHECK_INPUTS, type HedgeChecks } from "@/lib/hedge-checks";
import { isUsStockMarketOpen } from "@/lib/market-hours";
import { bpsOfUsd, breakEvenDays, dailyFundingUsd, fundingFlipped, paidDays, spotPerpFeesBps } from "@/lib/math";
import type { Asset, Market } from "@/lib/overview-model";
import { gradeSummary, type Flag, type ScannerAsset, type SpotRow } from "@/lib/scanner-model";
import type { SpotQuote } from "@/lib/spot-quotes";
import { historyKey, marketUrl, SPOT_PERP_SIZE_USD, SPOT_PERP_VENUE_ID } from "@/lib/venues";

export type ScanKind = "crypto" | "stocks" | "commodities";

export type ScanRow = {
  /** Phoenix history key, the same as the Earn row's. */
  key: string;
  asset: ScannerAsset;
  kind: ScanKind;
  /** Phoenix market symbol. */
  symbol: string;
  marketUrl: string;
  apr: number;
  openInterestUsd: number;
  volume24hUsd: number;
  /** CoinGecko maps the asset to a Solana token Jupiter can swap. */
  spotAvailable: boolean;
  /** Reserves of the spot token's top Solana pools (CoinGecko onchain); null without a spot token or an answer. */
  exitLiquidityUsd: number | null;
  /** CoinGecko market median; null under the venue minimum. */
  median: Benchmark | null;
  lasting: HedgeChecks["lasting"];
  status: "graded" | "building";
  grade: Grade | null;
  failed: FailedCheck[];
  summary: string;
  /** Shown first in the grade's explanation; null when there's nothing to add. */
  note: string | null;
  flags: Flag[];
  /** The market is one of Earn's rows. */
  hedgeable: boolean;
};

/** Crypto for coins; commodities for CoinGecko's commodity RWAs; stocks for the other RWAs (stocks, ETFs). */
export function scanKind(asset: Pick<Asset, "kind" | "assetType">): ScanKind {
  if (asset.kind === "coin") return "crypto";
  return asset.assetType === "commodity" ? "commodities" : "stocks";
}

/** Grade note for a market without a Jupiter quote: its break-even counts only Phoenix's costs. */
export const NO_QUOTE_NOTE = "No Jupiter quote yet: break-even counts Phoenix's fees and spread only.";

/** Every Phoenix market, one row each, highest funding first. */
export function buildScanRows(input: {
  markets: readonly Market[];
  /** Solana mint of each asset's spot token, from CoinGecko. */
  spotMints: Record<string, string>;
  /** Earn's rows: the markets that can be hedged. */
  earnRows: readonly SpotRow[];
  /** CoinGecko market median per asset key. */
  medians: Record<string, Benchmark>;
  /** Exit liquidity in USD per asset key. */
  liquidity: Record<string, number>;
  weeks: Record<string, number[] | null>;
  quotes: Record<string, SpotQuote>;
  dayAgoRates?: Record<string, number>;
  now: Date;
}): ScanRow[] {
  const earn = new Map(input.earnRows.map((r) => [r.key, r]));
  const usOpen = isUsStockMarketOpen(input.now);
  const rows: ScanRow[] = [];
  for (const m of input.markets) {
    if (m.venue.id !== SPOT_PERP_VENUE_ID) continue;
    const key = historyKey(m.venue.id, m.symbol);
    const mint = input.spotMints[m.asset.key];
    const liquidityUsd = mint ? (input.liquidity[m.asset.key] ?? null) : null;
    const median = input.medians[m.asset.key] ?? null;
    const equity = m.asset.assetType === "stock" || m.asset.assetType === "etf";

    const flags: Flag[] = [];
    const dayAgo = input.dayAgoRates?.[key];
    if (m.openInterestUsd < LIQUIDITY_MIN_OPEN_INTEREST_USD || m.volume24hUsd < LIQUIDITY_MIN_VOLUME_24H_USD) flags.push("thinBook");
    if (dayAgo !== undefined && fundingFlipped(m.hourlyRate, dayAgo)) flags.push("fundingFlipped");
    if (equity && !usOpen) flags.push("marketClosed");

    const base = {
      key,
      asset: { key: m.asset.key, kind: m.asset.kind, symbol: m.asset.symbol, name: m.asset.name, image: m.asset.image },
      kind: scanKind(m.asset),
      symbol: m.symbol,
      marketUrl: marketUrl(m.venue.id, m.symbol),
      apr: m.apr,
      openInterestUsd: m.openInterestUsd,
      volume24hUsd: m.volume24hUsd,
      spotAvailable: Boolean(mint),
      exitLiquidityUsd: liquidityUsd,
      median,
      flags,
    };

    const hedge = earn.get(key);
    if (hedge) {
      rows.push({
        ...base,
        lasting: hedge.checks.lasting,
        status: hedge.status,
        grade: hedge.grade,
        failed: hedge.failed,
        summary: hedge.summary,
        note: null,
        hedgeable: true,
      });
      continue;
    }

    const checks = hedgeChecks({
      ...NO_CHECK_INPUTS,
      median,
      liquidityUsd,
      apr: m.apr,
      hourlyRate: m.hourlyRate,
      amountUsd: SPOT_PERP_SIZE_USD,
      tokenised: m.asset.kind === "rwa",
    });
    // The Jupiter round trip counts only when it was quoted for this token.
    const quote = input.quotes[m.asset.key];
    const quoted = quote !== undefined && mint !== undefined && quote.mint === mint;
    const feesBps = spotPerpFeesBps({
      perpTakerFeeBps: m.venue.takerFeeBps,
      perpSpreadPercent: m.spreadPercent ?? 0,
      spotCostBps: quoted ? quote.costBps : 0,
    });
    const history = input.weeks[key] ?? null;
    const graded = gradeMarket({
      coingeckoFailed: failedChecks(checks),
      history,
      openInterestUsd: m.openInterestUsd,
      volume24hUsd: m.volume24hUsd,
      spreadPercent: m.spreadPercent,
      breakEvenDays: breakEvenDays(bpsOfUsd(SPOT_PERP_SIZE_USD, feesBps), dailyFundingUsd(SPOT_PERP_SIZE_USD, m.hourlyRate)),
      marketClosed: equity ? !usOpen : null,
    });
    rows.push({
      ...base,
      lasting: checks.lasting,
      status: graded.grade === null ? "building" : "graded",
      grade: graded.grade,
      failed: graded.failed,
      summary: gradeSummary(graded.grade, checkFacts(checks, history ? paidDays(history) : null)),
      note: quoted || m.apr <= 0 ? null : NO_QUOTE_NOTE,
      hedgeable: false,
    });
  }
  return sortScanRows(rows, "desc");
}

// ---------------------------------------------------------------------------
// Filters and sorting

export type ScanKindFilter = ScanKind | "all";

export type ScanFilters = {
  query: string;
  kind: ScanKindFilter;
  hedgeableOnly: boolean;
};

/** Search matches the asset symbol, its name or the Phoenix market symbol. */
export function filterScanRows<T extends Pick<ScanRow, "asset" | "symbol" | "kind" | "hedgeable">>(rows: readonly T[], f: ScanFilters): T[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && ![r.asset.symbol, r.asset.name, r.symbol].some((s) => s.toLowerCase().includes(q))) return false;
    if (f.kind !== "all" && r.kind !== f.kind) return false;
    if (f.hedgeableOnly && !r.hedgeable) return false;
    return true;
  });
}

export type SortDirection = "desc" | "asc";

/** By funding APR; ties by open interest, deepest first. Returns a new array. */
export function sortScanRows<T extends Pick<ScanRow, "apr" | "openInterestUsd">>(rows: readonly T[], direction: SortDirection): T[] {
  const sign = direction === "desc" ? 1 : -1;
  return [...rows].sort((a, b) => sign * (b.apr - a.apr) || b.openInterestUsd - a.openInterestUsd);
}
