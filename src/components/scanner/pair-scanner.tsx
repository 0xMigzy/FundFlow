"use client";

import { useId, useMemo, useState } from "react";
import { cn } from "cn";

import { PAIR_COPY } from "@/components/scanner/copy";
import {
  CoinCell,
  DataDelayed,
  EmptyResults,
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
import { ScannerHeading, useView, type View } from "@/components/scanner/scanner-heading";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { formatCompactUsd, formatInteger, formatPercent, formatUsd } from "@/lib/math";
import { buildPairs, filterRows, pairsBestFirst, type PairLeg, type PairMarket, type PairRow } from "@/lib/scanner-model";
import { PERP_PERP_SIZE_USD } from "@/lib/venues";

const DASH = (
  <>
    <span aria-hidden="true">—</span>
    <span className="sr-only">Not available</span>
  </>
);

function PriceDifference({ value }: { value: number | null }) {
  return value === null ? DASH : <>{formatPercent(value, { signed: true, decimals: 2 })}</>;
}

function LegLinks({ row, className }: { row: PairRow; className?: string }) {
  const link = (side: "Short" | "Long", l: PairLeg) => (
    <TradeLink href={l.marketUrl} srText={row.asset.symbol} className="min-h-9 px-2.5 text-[13px] font-normal">
      {side} on&nbsp;{l.venue.name}
    </TradeLink>
  );
  return (
    <td className={cn("row-full row-action px-4 py-3.5 text-right whitespace-nowrap", className)}>
      {link("Short", row.short)}
      <span className="inline-block w-1.5 max-sm:hidden" />
      {link("Long", row.long)}
    </td>
  );
}

export function PairScanner({
  markets,
  venues,
  fetchedAt,
  initialView,
}: {
  markets: PairMarket[];
  venues: VenueOption[];
  fetchedAt: number;
  initialView: View;
}) {
  const [view, setView] = useView(initialView);
  const [query, setQuery] = useState("");
  const [venuesOff, setVenuesOff] = useState<string[]>([]);
  const [venuesOpen, setVenuesOpen] = useState(false);
  const [watchOnly, setWatchOnly] = useState(false);
  const watchlist = useWatchlist();
  const ids = useId();
  const pro = view === "pro";

  // Re-pair within the chosen venues, so turning one off finds each coin's next best pair.
  const pairs = useMemo(
    () => buildPairs(markets, venuesOff.length ? venues.filter((v) => !venuesOff.includes(v.id)).map((v) => v.id) : null),
    [markets, venues, venuesOff]
  );
  const shown = useMemo(() => {
    const filtered = filterRows(pairs, {
      query,
      marketType: "all",
      venueIds: null,
      watchlist: watchOnly ? watchlist.keys : null,
      hideFlags: [],
    });
    // Pro is sorted by spread APR (its column says so); Simple shows pairs without flags first.
    return pro ? filtered : pairsBestFirst(filtered);
  }, [pairs, query, watchOnly, watchlist.keys, pro]);

  const logoOf = (venueId: string) => venues.find((v) => v.id === venueId)?.logo ?? null;
  const star = (r: PairRow) => ({
    starred: watchlist.keys.includes(r.asset.key),
    onStar: () => watchlist.toggle(r.asset.key),
  });
  const perDay = `a day on ${formatUsd(PERP_PERP_SIZE_USD)} each side`;

  return (
    <section aria-labelledby="pair-title" className="flex flex-col gap-4">
      <ScannerHeading
        id="pair-title"
        title={PAIR_COPY.title}
        view={view}
        onView={setView}
        simpleText={PAIR_COPY.simpleText}
        proText={PAIR_COPY.proText}
        tight
      />

      <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2.5">
        <SearchField
          id={`${ids}-search`}
          value={query}
          onChange={setQuery}
          placeholder="Search PUMP, JUP, HYPE"
          className="w-[240px]"
        />
        <VenueButton
          panelId={`${ids}-venues`}
          open={venuesOpen}
          onToggle={() => setVenuesOpen(!venuesOpen)}
          shown={venues.length - venuesOff.length}
          total={venues.length}
        />
        <WatchlistToggle on={watchOnly} count={watchlist.keys.length} onChange={setWatchOnly} />
        {venuesOpen && <VenuePanel id={`${ids}-venues`} venues={venues} off={venuesOff} onChange={setVenuesOff} />}
        <DataDelayed fetchedAt={fetchedAt} />
      </div>

      <p role="status" className="sr-only">
        {formatInteger(shown.length)} pairs shown
      </p>

      {shown.length === 0 ? (
        <EmptyResults>
          {watchOnly && watchlist.keys.length === 0
            ? "Nothing on your watchlist here yet. Tap the star next to a coin to add it."
            : venues.length - venuesOff.length < 2
              ? "Pick at least two venues to pair a coin across them."
              : "No pairs match these filters."}
        </EmptyResults>
      ) : pro ? (
        <div
          role="region"
          aria-label="Perp + perp funding, pro view"
          tabIndex={0}
          className="relative overflow-x-auto rounded-[14px] border bg-card shadow-sm"
        >
          <table className="w-full min-w-[1180px] border-collapse text-sm">
            <caption className="sr-only">Perp + perp funding scanner, sorted by spread APR descending.</caption>
            <thead>
              <tr className="border-b">
                <th scope="col" className={cn(TH, "px-4")}>
                  Asset
                </th>
                <th scope="col" className={TH}>
                  Short leg
                </th>
                <th scope="col" className={TH}>
                  Long leg
                </th>
                <th scope="col" aria-sort="descending" className={cn(TH, "py-3 text-right font-semibold")}>
                  Spread APR <span aria-hidden="true">↓</span>
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  You earn
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Price diff
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Short OI
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Long OI
                </th>
                <th scope="col" className={cn(TH, "px-4 text-right")}>
                  Trade on venue
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} className="border-t first:border-t-0">
                  <td className={cn(TD, "px-4")}>
                    <CoinCell image={r.asset.image} symbol={r.asset.symbol} flags={r.flags} {...star(r)} />
                  </td>
                  <td className={TD}>
                    <VenueCell name={r.short.venue.name} logo={logoOf(r.short.venue.id)}>
                      <span className="font-mono text-[13px] text-positive">{formatPercent(r.short.apr, { signed: true })}</span>
                    </VenueCell>
                  </td>
                  <td className={TD}>
                    <VenueCell name={r.long.venue.name} logo={logoOf(r.long.venue.id)}>
                      <span className="font-mono text-[13px] text-muted-foreground">
                        {formatPercent(r.long.apr, { signed: true })}
                      </span>
                    </VenueCell>
                  </td>
                  <td className={cn(TD, "text-right font-mono font-semibold text-positive")}>
                    {formatPercent(r.spreadApr, { signed: true })}
                  </td>
                  <td className={cn(TD, "text-right font-mono whitespace-nowrap")}>≈ {formatUsd(r.dailyUsd)}</td>
                  <td className={cn(TD, "text-right font-mono text-muted-foreground")}>
                    <PriceDifference value={r.priceDifference} />
                  </td>
                  <td className={cn(TD, "text-right font-mono")}>{formatCompactUsd(r.short.openInterestUsd)}</td>
                  <td className={cn(TD, "text-right font-mono")}>{formatCompactUsd(r.long.openInterestUsd)}</td>
                  <LegLinks row={r} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          role="region"
          aria-label="Perp + perp funding, simple view"
          tabIndex={0}
          className="relative overflow-x-auto rounded-[14px] border bg-card shadow-sm"
        >
          <table className="table-cards w-full min-w-[960px] border-collapse text-[15px]">
            <caption className="sr-only">Perp + perp funding scanner, simple view, best first.</caption>
            <thead>
              <tr className="border-b text-sm">
                <th scope="col" className={cn(TH, "px-4")}>
                  Coin
                </th>
                <th scope="col" className={TH}>
                  Bet against it on
                </th>
                <th scope="col" className={TH}>
                  Bet for it on
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Spread APR
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  You earn
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Price difference
                </th>
                <th scope="col" className={cn(TH, "px-4 text-right")}>
                  Trade on each exchange
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} className="border-t">
                  <td className="row-full px-4 py-3.5">
                    <CoinCell image={r.asset.image} symbol={r.asset.symbol} flags={r.flags} {...star(r)} />
                  </td>
                  <td data-label="Bet against it on" className={TD}>
                    <VenueCell name={r.short.venue.name} logo={logoOf(r.short.venue.id)} />
                  </td>
                  <td data-label="Bet for it on" className={TD}>
                    <VenueCell name={r.long.venue.name} logo={logoOf(r.long.venue.id)} />
                  </td>
                  <td data-label="Spread APR" className={cn(TD, "text-right")}>
                    <span className="font-mono text-positive">{formatPercent(r.spreadApr, { signed: true })}</span>
                  </td>
                  <td data-label="You earn" className={cn(TD, "text-right")}>
                    <div className="font-mono font-semibold text-positive">≈ {formatUsd(r.dailyUsd)}</div>
                    <div className="text-xs text-muted-foreground">{perDay}</div>
                  </td>
                  <td data-label="Price difference" className={cn(TD, "text-right")}>
                    <span className="font-mono text-muted-foreground">
                      <PriceDifference value={r.priceDifference} />
                    </span>
                  </td>
                  <LegLinks row={r} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
