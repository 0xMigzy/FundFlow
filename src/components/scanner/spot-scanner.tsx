"use client";

import { useId, useMemo, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import {
  CoinCell,
  DataDelayed,
  EmptyResults,
  FIELD,
  FlagChips,
  SearchField,
  TD,
  TH,
  TradeLink,
  VenueButton,
  VenueCell,
  VenuePanel,
  WatchlistToggle,
  type VenueOption,
} from "@/components/scanner/parts";
import { SPOT_COPY } from "@/components/scanner/copy";
import { ScannerHeading, useView, type View } from "@/components/scanner/scanner-heading";
import { Segmented } from "@/components/scanner/segmented";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import {
  dailyFundingUsd,
  formatBps,
  formatCompactUsd,
  formatDecimalDays,
  formatInteger,
  formatPercent,
  formatUsd,
} from "@/lib/math";
import { bestFirst, filterRows, FLAGS, type Flag, type MarketType, type SpotRow } from "@/lib/scanner-model";
import { SPOT_PERP_SIZE_USD } from "@/lib/venues";

const MARKET_TYPES = [
  { value: "crypto", label: "Crypto" },
  { value: "tradfi", label: "TradFi" },
  { value: "all", label: "All" },
] as const;

const MAX_AMOUNT_USD = 10_000_000;
// Twelve Pro columns fit 1440px with slightly tighter cells.
const PRO_TH = cn(TH, "px-1.5");
const PRO_TD = cn(TD, "px-1.5");

/** "1,000" → 1000; null unless a positive amount up to $10M. */
function parseAmount(text: string): number | null {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT_USD ? n : null;
}

/** "PUMP/USD[USDC-USDC]" (GMTrade, one market per pool) → "PUMP/USD" over "USDC-USDC pool"; other tickers as they are. */
function Ticker({ symbol }: { symbol: string }) {
  const match = /^(.+)\[(.+)\]$/.exec(symbol);
  return (
    <span className="block font-mono text-xs whitespace-nowrap text-muted-foreground">
      {match ? match[1] : symbol}
      {match && <span className="block text-[11px]">{match[2]} pool</span>}
    </span>
  );
}

const DASH = (
  <>
    <span aria-hidden="true">—</span>
    <span className="sr-only">Not known yet</span>
  </>
);

export function SpotScanner({
  rows,
  venues,
  fetchedAt,
  initialView,
}: {
  rows: SpotRow[];
  venues: VenueOption[];
  fetchedAt: number;
  initialView: View;
}) {
  const [view, setView] = useView(initialView);
  const [query, setQuery] = useState("");
  const [marketType, setMarketType] = useState<MarketType>("crypto");
  const [venuesOff, setVenuesOff] = useState<string[]>([]);
  const [venuesOpen, setVenuesOpen] = useState(false);
  const [watchOnly, setWatchOnly] = useState(false);
  const [hideFlags, setHideFlags] = useState<Flag[]>([]);
  const [amountText, setAmountText] = useState(formatInteger(SPOT_PERP_SIZE_USD));
  const [ascending, setAscending] = useState(false);
  const watchlist = useWatchlist();
  const ids = useId();

  const amount = parseAmount(amountText);
  const amountUsd = amount ?? SPOT_PERP_SIZE_USD;
  const pro = view === "pro";
  const venueIds = venuesOff.length ? venues.filter((v) => !venuesOff.includes(v.id)).map((v) => v.id) : null;

  const shown = useMemo(() => {
    const filtered = filterRows(rows, {
      query,
      marketType,
      venueIds,
      watchlist: watchOnly ? watchlist.keys : null,
      // Flag chips only exist in Pro.
      hideFlags: pro ? hideFlags : [],
    });
    if (!pro) return bestFirst(filtered);
    // Pro: rows arrive best net APR first; rows without a spot price stay last either way.
    if (!ascending) return filtered;
    const priced = filtered.filter((r) => r.netApr !== null).reverse();
    return [...priced, ...filtered.filter((r) => r.netApr === null)];
  }, [rows, query, marketType, venueIds, watchOnly, watchlist.keys, pro, hideFlags, ascending]);

  const logoOf = (venueId: string) => venues.find((v) => v.id === venueId)?.logo ?? null;
  const shownVenues = venues.length - venuesOff.length;
  const earn = (r: SpotRow) => formatUsd(dailyFundingUsd(amountUsd, r.hourlyRate));

  return (
    <>
      <ScannerHeading
        id="spot-title"
        title={SPOT_COPY.title}
        view={view}
        onView={setView}
        simpleText={SPOT_COPY.simpleText}
        proText={SPOT_COPY.proText}
      />

      <section aria-label="Filters" className="flex flex-wrap items-center gap-2.5">
        <SearchField
          id={`${ids}-search`}
          value={query}
          onChange={setQuery}
          placeholder="Search JUP, SOL, TSLA"
          className="w-[210px]"
        />
        <Segmented label="Market type" value={marketType} options={MARKET_TYPES} onChange={setMarketType} />
        <VenueButton
          panelId={`${ids}-venues`}
          open={venuesOpen}
          onToggle={() => setVenuesOpen(!venuesOpen)}
          shown={shownVenues}
          total={venues.length}
        />
        <WatchlistToggle on={watchOnly} count={watchlist.keys.length} onChange={setWatchOnly} />
        {venuesOpen && <VenuePanel id={`${ids}-venues`} venues={venues} off={venuesOff} onChange={setVenuesOff} />}
        <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
          <label htmlFor={`${ids}-amount`}>Size per leg</label>
          <div className="relative">
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 font-mono text-foreground">
              $
            </span>
            <input
              id={`${ids}-amount`}
              inputMode="decimal"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              aria-invalid={amount === null}
              aria-describedby={amount === null ? `${ids}-amount-error` : undefined}
              className={cn(
                FIELD,
                "h-9 w-[110px] pr-2.5 pl-6 font-mono text-[15px] text-foreground outline-none aria-invalid:border-destructive max-sm:h-11"
              )}
            />
          </div>
          {amount === null && (
            <span id={`${ids}-amount-error`} className="text-destructive">
              Enter an amount up to $10,000,000
            </span>
          )}
        </div>
        {pro && <FlagChips flags={FLAGS} hidden={hideFlags} onChange={setHideFlags} />}
      </section>

      <section aria-label="Hedge results" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-[13px] text-muted-foreground">
            {formatInteger(shown.length)} of {formatInteger(rows.length)} hedges shown across{" "}
            {formatInteger(shownVenues)} Solana {shownVenues === 1 ? "venue" : "venues"}
          </p>
          <DataDelayed fetchedAt={fetchedAt} />
        </div>
        {shown.length === 0 ? (
          <EmptyResults>
            {watchOnly && watchlist.keys.length === 0
              ? "Nothing on your watchlist here yet. Tap the star next to a coin to add it."
              : rows.length === 0
                ? "No Solana perp pays shorts right now."
                : "No hedges match these filters."}
          </EmptyResults>
        ) : pro ? (
          <div
            role="region"
            aria-label="Spot + perp hedges, pro view"
            tabIndex={0}
            className="relative overflow-x-auto rounded-[14px] border bg-card shadow-sm"
          >
            <table className="w-full min-w-[1180px] border-collapse text-sm">
              <caption className="sr-only">
                Spot + perp hedges, sorted by net APR {ascending ? "ascending" : "descending"}.
              </caption>
              <thead>
                <tr className="border-b">
                  <th scope="col" className={cn(PRO_TH, "px-4")}>
                    Grade
                  </th>
                  <th scope="col" className={PRO_TH}>
                    Coin
                  </th>
                  <th scope="col" className={PRO_TH}>
                    Short the perp on
                  </th>
                  <th scope="col" className={cn(PRO_TH, "text-right")}>
                    You earn
                  </th>
                  <th scope="col" className={cn(PRO_TH, "text-right")}>
                    Funding APR
                  </th>
                  <th scope="col" className={cn(PRO_TH, "text-right")}>
                    <abbr title="Open interest" className="no-underline">
                      OI
                    </abbr>
                    <span className="sr-only"> (open interest)</span>
                  </th>
                  <th scope="col" className={cn(PRO_TH, "text-right")}>
                    24h volume
                  </th>
                  <th scope="col" className={cn(PRO_TH, "text-right")}>
                    Spread
                  </th>
                  <th scope="col" className={cn(PRO_TH, "text-right")}>
                    Fees
                  </th>
                  <th scope="col" className={cn(PRO_TH, "text-right")}>
                    Break-even
                  </th>
                  <th
                    scope="col"
                    aria-sort={ascending ? "ascending" : "descending"}
                    className="px-1.5 py-1.5 text-right font-medium"
                  >
                    <button
                      type="button"
                      onClick={() => setAscending(!ascending)}
                      className="inline-flex items-center gap-1 rounded-md px-0.5 py-1.5 text-[13px] font-semibold whitespace-nowrap text-accent-foreground max-sm:min-h-11"
                    >
                      Net APR (7d)
                      {ascending ? (
                        <ArrowUp aria-hidden="true" className="size-3.5" />
                      ) : (
                        <ArrowDown aria-hidden="true" className="size-3.5" />
                      )}
                      <span className="sr-only">, sorted {ascending ? "ascending" : "descending"}. Activate to reverse.</span>
                    </button>
                  </th>
                  <th scope="col" className={cn(PRO_TH, "px-4 text-right")}>
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.key} className="border-t first:border-t-0">
                    <td className={cn(PRO_TD, "px-4")}>
                      <GradeBadge state={r} letter />
                    </td>
                    <td className={PRO_TD}>
                      <CoinCell
                        image={r.asset.image}
                        symbol={r.asset.symbol}
                        flags={r.flags}
                        starred={watchlist.keys.includes(r.asset.key)}
                        onStar={() => watchlist.toggle(r.asset.key)}
                      />
                    </td>
                    <td className={PRO_TD}>
                      <VenueCell name={r.venue.name} logo={logoOf(r.venue.id)} stacked>
                        <Ticker symbol={r.symbol} />
                      </VenueCell>
                    </td>
                    <td className={cn(PRO_TD, "text-right font-mono whitespace-nowrap text-positive")}>≈ {earn(r)}</td>
                    <td className={cn(PRO_TD, "text-right font-mono text-positive")}>
                      {formatPercent(r.apr, { signed: true })}
                    </td>
                    <td className={cn(PRO_TD, "text-right font-mono")}>{formatCompactUsd(r.openInterestUsd)}</td>
                    <td className={cn(PRO_TD, "text-right font-mono")}>{formatCompactUsd(r.volume24hUsd)}</td>
                    <td className={cn(PRO_TD, "text-right font-mono text-muted-foreground")}>
                      {r.spreadPercent === null ? DASH : formatPercent(r.spreadPercent / 100, { decimals: 2 })}
                    </td>
                    <td className={cn(PRO_TD, "text-right font-mono whitespace-nowrap text-muted-foreground")}>
                      {r.feesBps === null ? DASH : formatBps(r.feesBps)}
                    </td>
                    <td className={cn(PRO_TD, "text-right font-mono")}>
                      {r.breakEvenDays === null ? DASH : formatDecimalDays(r.breakEvenDays, { short: true })}
                    </td>
                    <td
                      className={cn(
                        TD,
                        "text-right font-mono font-semibold",
                        r.netApr !== null && r.netApr < 0 ? "text-destructive" : "text-positive"
                      )}
                    >
                      {r.netApr === null ? DASH : formatPercent(r.netApr, { signed: true })}
                    </td>
                    <td className={cn(PRO_TD, "px-4 text-right whitespace-nowrap")}>
                      <div className="flex flex-col items-end gap-1">
                        <TradeLink href={r.marketUrl} srText={`${r.asset.symbol} on ${r.venue.name}`}>
                          Trade
                        </TradeLink>
                        <span className="text-xs text-muted-foreground">One-click coming soon</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div
            role="region"
            aria-label="Spot + perp hedges, simple view"
            tabIndex={0}
            className="relative overflow-x-auto rounded-[14px] border bg-card shadow-sm"
          >
            <table className="table-cards w-full min-w-[820px] border-collapse text-[15px]">
              <caption className="sr-only">Spot + perp hedges, simple view, best first.</caption>
              <thead>
                <tr className="border-b text-sm">
                  <th scope="col" className={cn(TH, "px-4")}>
                    Coin
                  </th>
                  <th scope="col" className={TH}>
                    Bet against it on
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    You earn
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Fees paid back in
                  </th>
                  <th scope="col" className={TH}>
                    Risk
                  </th>
                  <th scope="col" className={cn(TH, "px-4 text-right")}>
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.key} className="border-t">
                    <td className="row-full px-4 py-3.5">
                      <CoinCell
                        image={r.asset.image}
                        symbol={r.asset.symbol}
                        flags={r.flags}
                        starred={watchlist.keys.includes(r.asset.key)}
                        onStar={() => watchlist.toggle(r.asset.key)}
                      />
                    </td>
                    <td data-label="Bet against it on" className={TD}>
                      <VenueCell name={r.venue.name} logo={logoOf(r.venue.id)} />
                    </td>
                    <td data-label="You earn" className={cn(TD, "text-right")}>
                      <div className="font-mono font-semibold text-positive">≈ {earn(r)}</div>
                      <div className="text-xs text-muted-foreground">a day on {formatUsd(amountUsd)}</div>
                    </td>
                    <td data-label="Fees paid back in" className={cn(TD, "text-right")}>
                      {r.breakEvenDays === null ? DASH : formatDecimalDays(r.breakEvenDays)}
                    </td>
                    <td data-label="Risk" className={TD}>
                      <GradeBadge state={r} />
                    </td>
                    <td className="row-full row-action px-4 py-3.5 text-right whitespace-nowrap">
                      <div className="flex flex-col items-end gap-1">
                        <TradeLink href={r.marketUrl} srText={`${r.asset.symbol} on ${r.venue.name}`}>
                          Trade
                        </TradeLink>
                        <span className="text-xs text-muted-foreground">One-click coming soon</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
