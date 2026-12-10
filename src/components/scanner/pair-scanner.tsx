"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { cn } from "cn";

import { ReturnOnCapital } from "@/components/return-on-capital";
import { GradeBadge } from "@/components/grade-badge";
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
  WatchlistToggle,
} from "@/components/scanner/parts";
import { ScannerHeading } from "@/components/scanner/scanner-heading";
import { useWatchlist } from "@/components/scanner/use-watchlist";
import { VenuePickerPanel } from "@/components/scanner/venue-picker-panel";
import { VenueIcon, VenueTypeBadge } from "@/components/venue-icon";
import { gradeDataNote, pairBuildingNote } from "@/lib/grades";
import { formatCompactUsd, formatInteger, formatPercent, formatUsd } from "@/lib/math";
import type { PairData } from "@/lib/pair-data";
import { bestPairs, filterRows, type PairLeg, type PairRow } from "@/lib/scanner-model";
import { countOn, readPickerMemory, type PickerVenue, type VenueSection } from "@/lib/venue-picker";
import { PERP_PERP_SIZE_USD } from "@/lib/venues";

const DASH = (
  <>
    <span aria-hidden="true">—</span>
    <span className="sr-only">Not available</span>
  </>
);

const MEMORY_KEY = "fundflow:perp-perp-venues";

function LegCell({ leg, tone }: { leg: PairLeg; tone: "positive" | "muted" }) {
  return (
    <VenueCell name={leg.venue.name} logo={leg.venue.logo} stacked>
      <div className="flex items-center gap-1.5">
        <span className={cn("font-mono text-[13px]", tone === "positive" ? "text-positive" : "text-muted-foreground")}>
          {formatPercent(leg.apr, { signed: true })}
        </span>
        <VenueTypeBadge type={leg.venue.type} />
      </div>
    </VenueCell>
  );
}

/** Ticked venues and closed sections, remembered in localStorage; read after mount so the server render matches. */
function usePickerMemory(venues: readonly PickerVenue[]) {
  const [off, setOff] = useState<Set<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState<VenueSection[]>([]);
  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(MEMORY_KEY);
    } catch {
      // Storage blocked (private mode, settings): start with every venue on.
    }
    const memory = readPickerMemory(raw, venues);
    // Restoring saved choices once, after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOff(new Set(memory.off));
    setCollapsed(memory.collapsed);
  }, [venues]);
  const save = (nextOff: ReadonlySet<string>, nextCollapsed: readonly VenueSection[]) => {
    try {
      window.localStorage.setItem(MEMORY_KEY, JSON.stringify({ off: [...nextOff], collapsed: nextCollapsed }));
    } catch {
      // Not remembered; the choice still applies now.
    }
  };
  return {
    off,
    collapsed,
    setOff: (next: Set<string>) => {
      setOff(next);
      save(next, collapsed);
    },
    setCollapsed: (next: VenueSection[]) => {
      setCollapsed(next);
      save(off, next);
    },
  };
}

/** Perp + perp: each coin's best pair across the ticked venues, always with a Solana leg. */
export function PairScanner({ data }: { data: PairData }) {
  const [query, setQuery] = useState("");
  const [venuesOpen, setVenuesOpen] = useState(false);
  const [watchOnly, setWatchOnly] = useState(false);
  const watchlist = useWatchlist();
  const ids = useId();
  const pickerVenues = useMemo(() => data.venues.map((v) => ({ id: v.id, name: v.name, section: v.type })), [data.venues]);
  const venueMap = useMemo(() => Object.fromEntries(data.venues.map((v) => [v.id, v])), [data.venues]);
  const picker = usePickerMemory(pickerVenues);
  const counts = countOn(pickerVenues, picker.off);

  // Re-pair within the ticked venues, so unticking one finds each coin's next best pair.
  const pairs = useMemo(() => bestPairs(data.universe, venueMap, (id) => !picker.off.has(id)), [data.universe, venueMap, picker.off]);
  const shown = useMemo(
    () => filterRows(pairs, { query, marketType: "all", watchlist: watchOnly ? watchlist.keys : null }),
    [pairs, query, watchOnly, watchlist.keys]
  );

  const star = (r: PairRow) => ({
    starred: watchlist.keys.includes(r.asset.key),
    onStar: () => watchlist.toggle(r.asset.key),
  });

  return (
    <section aria-labelledby="pair-title" className="flex flex-col gap-4">
      <ScannerHeading id="pair-title" copy={PAIR_COPY} />

      <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2.5">
        <SearchField id={`${ids}-search`} value={query} onChange={setQuery} placeholder="Search SOL, JUP, NVDA" className="w-[240px]" />
        <VenueButton
          panelId={`${ids}-venues`}
          open={venuesOpen}
          onToggle={() => setVenuesOpen(!venuesOpen)}
          shown={counts.on}
          total={counts.total}
        />
        <WatchlistToggle on={watchOnly} count={watchlist.keys.length} onChange={setWatchOnly} />
        {venuesOpen && (
          <VenuePickerPanel
            id={`${ids}-venues`}
            venues={data.venues}
            off={picker.off}
            collapsed={picker.collapsed}
            onChange={picker.setOff}
            onCollapse={picker.setCollapsed}
          />
        )}
        <DataDelayed fetchedAt={data.fetchedAt} />
      </div>

      <p role="status" className="sr-only">
        {formatInteger(shown.length)} pairs shown
      </p>

      {shown.length === 0 ? (
        <EmptyResults>
          {counts.on < 2
            ? "Tick at least one more venue to pair the Solana venue with."
            : watchOnly && watchlist.keys.length === 0
              ? "Nothing on your watchlist here yet. Tap the star next to a coin to add it."
              : pairs.length === 0
                ? "No coin pays more funding on one of these venues than another right now."
                : "No pairs match these filters."}
        </EmptyResults>
      ) : (
        <div role="region" aria-label="Funding spread pairs" tabIndex={0} className="relative overflow-x-auto rounded-[14px] border bg-card shadow-sm">
          <table className="table-cards w-full min-w-[1120px] border-collapse text-[15px]">
            <caption className="sr-only">
              Funding spread pairs, each with a Solana leg: pairs between deep books with precise rates first, then by net
              APR after both venues&apos; taker fees, highest first.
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
                <th scope="col" aria-sort="descending" className={cn(TH, "text-right font-semibold text-foreground")}>
                  Net APR <span aria-hidden="true">↓</span>
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  You earn
                  <span className="block text-xs font-normal text-muted-foreground">
                    a day, {formatCompactUsd(PERP_PERP_SIZE_USD)} each side
                  </span>
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Price diff
                </th>
                <th scope="col" className={TH}>
                  Risk
                </th>
                <th scope="col" className={cn(TH, "px-4 text-right")}>
                  Trade on venue
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const building = r.grade.grade === null;
                return (
                  <tr key={r.key} className="border-t">
                    <td className="row-full px-4 py-3.5">
                      <CoinCell image={r.asset.image} symbol={r.asset.symbol} flags={r.flags} {...star(r)} />
                    </td>
                    <td data-label="Short on" className={TD}>
                      <LegCell leg={r.short} tone="positive" />
                    </td>
                    <td data-label="Long on" className={TD}>
                      <LegCell leg={r.long} tone="muted" />
                    </td>
                    <td data-label="Spread APR" className={cn(TD, "text-right")}>
                      <span className="font-mono text-positive">{formatPercent(r.spreadApr, { signed: true })}</span>
                    </td>
                    <td data-label="Net APR" className={cn(TD, "text-right")}>
                      <span className={cn("font-mono font-semibold", r.netApr < 0 ? "text-destructive" : "text-positive")}>
                        {formatPercent(r.netApr, { signed: true })}
                      </span>
                      <ReturnOnCapital value={r.returnOnCapital} />
                    </td>
                    <td data-label="You earn" className={cn(TD, "text-right whitespace-nowrap")}>
                      <span className="font-mono font-semibold text-positive">≈ {formatUsd(r.dailyUsd)}</span>
                      <span className="sr-only"> a day on {formatUsd(PERP_PERP_SIZE_USD)} each side</span>
                    </td>
                    <td data-label="Price diff" className={cn(TD, "text-right")}>
                      <span className="font-mono text-muted-foreground">
                        {r.priceDifference === null ? DASH : formatPercent(r.priceDifference, { signed: true, decimals: 2 })}
                      </span>
                    </td>
                    <td data-label="Risk" className={TD}>
                      <GradeBadge
                        state={{
                          grade: r.grade.grade,
                          status: building ? "building" : "graded",
                          failed: r.grade.failed,
                          note: building ? pairBuildingNote(r.grade.hours, r.grade.spanHours) : gradeDataNote(r.grade.hours, r.grade.spanHours, r.grade.capped),
                        }}
                      />
                      {!building && gradeDataNote(r.grade.hours, r.grade.spanHours, r.grade.capped) && (
                        <div className="mt-1 text-xs text-muted-foreground">
                          {formatInteger(r.grade.hours)} of {formatInteger(Math.max(r.grade.hours, r.grade.spanHours))} hours recorded
                        </div>
                      )}
                    </td>
                    <td className="row-full row-action px-4 py-3.5 text-right whitespace-nowrap">
                      <div className="flex flex-col items-end gap-1.5 max-sm:flex-row max-sm:flex-wrap max-sm:items-stretch">
                        <TradeLink href={r.short.marketUrl} srText={`short ${r.asset.symbol} on ${r.short.venue.name}`} className="min-h-9 gap-1.5 px-2.5 text-[13px] font-normal">
                          Short on <VenueIcon name={r.short.venue.name} logo={r.short.venue.logo} /> {r.short.venue.name}
                        </TradeLink>
                        <TradeLink href={r.long.marketUrl} srText={`long ${r.asset.symbol} on ${r.long.venue.name}`} className="min-h-9 gap-1.5 px-2.5 text-[13px] font-normal">
                          Long on <VenueIcon name={r.long.venue.name} logo={r.long.venue.logo} /> {r.long.venue.name}
                        </TradeLink>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
