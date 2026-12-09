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
import { ScannerHeading } from "@/components/scanner/scanner-heading";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { formatInteger, formatPercent, formatUsd } from "@/lib/math";
import { buildPairs, filterRows, pairsBestFirst, type PairLeg, type PairMarket, type PairRow } from "@/lib/scanner-model";
import { PERP_PERP_SIZE_USD } from "@/lib/venues";

const DASH = (
  <>
    <span aria-hidden="true">—</span>
    <span className="sr-only">Not available</span>
  </>
);

function LegCell({ leg, logo, tone }: { leg: PairLeg; logo: string | null; tone: "positive" | "muted" }) {
  return (
    <VenueCell name={leg.venue.name} logo={logo} stacked>
      <span className={cn("block font-mono text-xs", tone === "positive" ? "text-positive" : "text-muted-foreground")}>
        {formatPercent(leg.apr, { signed: true })}
      </span>
    </VenueCell>
  );
}

/** Perp + perp: one pair per coin across Phoenix, Pacifica and BULK, pairs between deep books first. */
export function PairScanner({
  markets,
  venues,
  fetchedAt,
}: {
  markets: PairMarket[];
  venues: VenueOption[];
  fetchedAt: number;
}) {
  const [query, setQuery] = useState("");
  const [venuesOff, setVenuesOff] = useState<string[]>([]);
  const [venuesOpen, setVenuesOpen] = useState(false);
  const [watchOnly, setWatchOnly] = useState(false);
  const watchlist = useWatchlist();
  const ids = useId();
  const venuesOn = venues.length - venuesOff.length;

  // Re-pair within the chosen venues, so turning one off finds each coin's next best pair.
  const pairs = useMemo(
    () => buildPairs(markets, venuesOff.length ? venues.filter((v) => !venuesOff.includes(v.id)).map((v) => v.id) : null),
    [markets, venues, venuesOff]
  );
  const shown = useMemo(
    () => pairsBestFirst(filterRows(pairs, { query, marketType: "all", watchlist: watchOnly ? watchlist.keys : null })),
    [pairs, query, watchOnly, watchlist.keys]
  );

  const logoOf = (venueId: string) => venues.find((v) => v.id === venueId)?.logo ?? null;
  const star = (r: PairRow) => ({
    starred: watchlist.keys.includes(r.asset.key),
    onStar: () => watchlist.toggle(r.asset.key),
  });

  return (
    <section aria-labelledby="pair-title" className="flex flex-col gap-4">
      <ScannerHeading id="pair-title" copy={PAIR_COPY} />

      <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2.5">
        <SearchField
          id={`${ids}-search`}
          value={query}
          onChange={setQuery}
          placeholder="Search SOL, JUP, NVDA"
          className="w-[240px]"
        />
        <VenueButton
          panelId={`${ids}-venues`}
          open={venuesOpen}
          onToggle={() => setVenuesOpen(!venuesOpen)}
          shown={venuesOn}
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
          {venuesOn < 2
            ? "Pick at least two venues to pair a coin across them."
            : watchOnly && watchlist.keys.length === 0
              ? "Nothing on your watchlist here yet. Tap the star next to a coin to add it."
              : pairs.length === 0
                ? "No coin pays more funding on one of these venues than another right now."
                : "No pairs match these filters."}
        </EmptyResults>
      ) : (
        <div
          role="region"
          aria-label="Perp + perp funding pairs"
          tabIndex={0}
          className="relative overflow-x-auto rounded-[14px] border bg-card shadow-sm"
        >
          <table className="table-cards w-full min-w-[1000px] border-collapse text-[15px]">
            <caption className="sr-only">
              Perp + perp funding pairs across Phoenix, Pacifica and BULK; pairs between deep books first, then by spread
              APR, highest first.
            </caption>
            <thead>
              <tr className="border-b text-sm">
                <th scope="col" className={cn(TH, "px-4")}>
                  Coin
                </th>
                <th scope="col" className={TH}>
                  Short on
                </th>
                <th scope="col" className={TH}>
                  Long on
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
                  Trade on each venue
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} className="border-t">
                  <td className="row-full px-4 py-3.5">
                    <CoinCell image={r.asset.image} symbol={r.asset.symbol} flags={r.flags} {...star(r)} />
                  </td>
                  <td data-label="Short on" className={TD}>
                    <LegCell leg={r.short} logo={logoOf(r.short.venue.id)} tone="positive" />
                  </td>
                  <td data-label="Long on" className={TD}>
                    <LegCell leg={r.long} logo={logoOf(r.long.venue.id)} tone="muted" />
                  </td>
                  <td data-label="Spread APR" className={cn(TD, "text-right")}>
                    <span className="font-mono font-semibold text-positive">{formatPercent(r.spreadApr, { signed: true })}</span>
                  </td>
                  <td data-label="You earn" className={cn(TD, "text-right")}>
                    <div className="font-mono font-semibold text-positive">≈ {formatUsd(r.dailyUsd)}</div>
                    <div className="text-xs text-muted-foreground">a day on {formatUsd(PERP_PERP_SIZE_USD)} each side</div>
                  </td>
                  <td data-label="Price difference" className={cn(TD, "text-right")}>
                    <span className="font-mono text-muted-foreground">
                      {r.priceDifference === null ? DASH : formatPercent(r.priceDifference, { signed: true, decimals: 2 })}
                    </span>
                  </td>
                  <td className="row-full row-action px-4 py-3.5 text-right whitespace-nowrap">
                    <TradeLink href={r.short.marketUrl} srText={`short ${r.asset.symbol}`} className="min-h-9 px-2.5 text-[13px] font-normal">
                      Short on&nbsp;{r.short.venue.name}
                    </TradeLink>
                    <span className="inline-block w-1.5 max-sm:hidden" />
                    <TradeLink href={r.long.marketUrl} srText={`long ${r.asset.symbol}`} className="min-h-9 px-2.5 text-[13px] font-normal">
                      Long on&nbsp;{r.long.venue.name}
                    </TradeLink>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
