"use client";

import Link from "next/link";
import { cn } from "cn";

import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { InfoTip } from "@/components/earn/opportunity-parts";
import { GradeBadge } from "@/components/grade-badge";
import { ROUTE_TYPE_LABEL, intervalLabel, MEDIAN_LABEL, medianVerdict, sourceLabel, sumKnown } from "@/components/scan/figures";
import { RATE_DECIMALS, SignedRate, venueOf, type VenueLookup } from "@/components/scan/route-parts";
import { TradeLink } from "@/components/scanner/parts";
import { VenueIcon } from "@/components/venue-icon";
import { STEADY_HISTORY_HOURS } from "@/lib/grades";
import {
  formatBps,
  formatCompactUsd,
  formatInteger,
  formatPercent,
  formatUsdFine,
  fundingAprFromHourlyRate,
  shareOf,
} from "@/lib/math";
import { earnHref } from "@/lib/overview-model";
import { per8hRate, type Route, type ScanLeg, type ScanMarket, type ScanRowView } from "@/lib/scan-routes";

const DASH = (
  <>
    <span aria-hidden="true">—</span>
    <span className="sr-only">Not available</span>
  </>
);

export const GROSS_APR_NOTE =
  "Gross APR is per leg: gross annualised funding on one leg's notional. Both legs need margin, so the return on total capital at 1× is about half. Before trading fees, slippage, borrowing costs and collateral requirements.";

function Figure({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="min-w-0 text-muted-foreground">
        {label}
        {hint && <span className="block text-xs">{hint}</span>}
      </dt>
      <dd className="text-right font-mono tabular-nums">{children}</dd>
    </div>
  );
}

function Stat({ label, scope, children }: { label: string; scope: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border bg-card px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-mono text-base font-semibold tabular-nums">{children}</dd>
      <dd className="text-xs text-muted-foreground">{scope}</dd>
    </div>
  );
}

const venueCount = (n: number) => `${formatInteger(n)} ${n === 1 ? "venue" : "venues"}`;

/** Best Gross APR, the route count, and open interest and volume summed over the venues the routes use. */
function RouteSummary({ row }: { row: ScanRowView }) {
  const { market, routes, best } = row;
  const legs = [...new Set(routes.flatMap((r) => [r.long, r.short]))].map((i) => market.legs[i]);
  const oi = sumKnown(legs.map((l) => l.openInterestUsd));
  const volume = sumKnown(legs.map((l) => l.volume24hUsd));
  return (
    <dl aria-label={`Route summary for ${market.asset.symbol}`} className="grid grid-cols-2 gap-2 md:grid-cols-4">
      <Stat label="Best Gross APR" scope="Best route, per leg">
        <SignedRate value={best.grossApr} />
      </Stat>
      <Stat label="Eligible routes" scope="This market, current venues and filters">
        {formatInteger(routes.length)}
      </Stat>
      <Stat label="Open interest" scope={oi ? `Aggregate, ${venueCount(oi.count)} · via CoinGecko` : "Aggregate · not reported"}>
        {oi ? formatCompactUsd(oi.total) : DASH}
      </Stat>
      <Stat label="24h volume" scope={volume ? `Aggregate, ${venueCount(volume.count)} · via CoinGecko` : "Aggregate · not reported"}>
        {volume ? formatCompactUsd(volume.total) : DASH}
      </Stat>
    </dl>
  );
}

/** Every eligible route as a radio list (arrow keys move between them); the selected one is inspected beside it. */
function RouteChoices({
  row,
  venues,
  selected,
  onSelect,
  name,
}: {
  row: ScanRowView;
  venues: VenueLookup;
  selected: Route;
  onSelect: (routeKey: string) => void;
  name: string;
}) {
  const { market, routes, best } = row;
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">Compare routes</legend>
      <div aria-hidden="true" className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5.5rem_6.5rem_5rem] gap-2 px-3 text-xs text-muted-foreground max-md:hidden">
        <span>Long</span>
        <span>Short</span>
        <span>Route type</span>
        <span className="text-right">Funding spread</span>
        <span className="text-right">Gross APR</span>
      </div>
      <div className="flex max-h-[360px] flex-col gap-1 overflow-y-auto p-0.5">
        {routes.map((route) => {
          const long = venueOf(venues, market.legs[route.long].venueId);
          const short = venueOf(venues, market.legs[route.short].venueId);
          const checked = route.key === selected.key;
          return (
            <label
              key={route.key}
              className={cn(
                "relative grid min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50 max-md:grid-cols-2 max-md:gap-y-1",
                "md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5.5rem_6.5rem_5rem]",
                checked ? "border-primary bg-accent/60" : "bg-card hover:bg-muted"
              )}
            >
              <input type="radio" name={name} value={route.key} checked={checked} onChange={() => onSelect(route.key)} className="sr-only" />
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="text-xs text-muted-foreground md:sr-only">Long</span>
                <VenueIcon name={long.name} logo={long.logo} />
                <span className="truncate">{long.name}</span>
              </span>
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="text-xs text-muted-foreground md:sr-only">Short</span>
                <VenueIcon name={short.name} logo={short.logo} />
                <span className="truncate">{short.name}</span>
              </span>
              <span className="text-xs text-muted-foreground">
                <span className="sr-only">Route type </span>
                <span className="whitespace-nowrap">{ROUTE_TYPE_LABEL[route.type]}</span>
                {route.key === best.key && <span className="ml-1.5 font-medium whitespace-nowrap text-accent-foreground">Best</span>}
              </span>
              <span className="text-right max-md:text-left">
                <span className="sr-only">Funding spread </span>
                <SignedRate value={route.spread8h} decimals={RATE_DECIMALS} />
                <span className="text-xs text-muted-foreground"> / 8h</span>
              </span>
              <span className="text-right">
                <span className="sr-only">Gross APR </span>
                <SignedRate value={route.grossApr} className="font-semibold" />
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** One leg's funding, interval, depth and fees, each with its source. */
function LegFacts({ side, leg, assetSymbol, venues }: { side: "Long" | "Short"; leg: ScanLeg; assetSymbol: string; venues: VenueLookup }) {
  const venue = venueOf(venues, leg.venueId);
  const interval = intervalLabel(leg.intervalHours);
  const rateSource = sourceLabel(leg.source, venue.name);
  return (
    <section aria-label={`${side} leg on ${venue.name}`} className="flex min-w-0 flex-col rounded-lg border bg-card px-3 py-2">
      <h4 className="flex items-center gap-1.5 font-medium">
        <span className="text-xs font-normal text-muted-foreground uppercase">{side}</span>
        <VenueIcon name={venue.name} logo={venue.logo} />
        {venue.name}
      </h4>
      <p className="text-xs break-all text-muted-foreground">
        {leg.symbol}
        {leg.multiplier !== 1 && ` · priced per ${formatInteger(leg.multiplier)} ${assetSymbol}`}
      </p>
      <dl className="mt-1 divide-y text-[13px]">
        <Figure label={`Funding per ${interval}`} hint={rateSource}>
          <SignedRate value={leg.ratePerInterval} decimals={RATE_DECIMALS} neutral />
        </Figure>
        <Figure label="Settlement interval" hint={rateSource}>
          {leg.intervalHours === 1 ? "Hourly" : `Every ${interval}`}
        </Figure>
        <Figure label="Normalised to 8h" hint="Rate ÷ interval hours × 8">
          <SignedRate value={per8hRate(leg.hourlyRate)} decimals={RATE_DECIMALS} neutral />
        </Figure>
        {leg.dayAgoHourlyRate !== null && (
          <Figure label="24h ago, per 8h" hint="Stored hourly history">
            <SignedRate value={per8hRate(leg.dayAgoHourlyRate)} decimals={RATE_DECIMALS} neutral />
          </Figure>
        )}
        <Figure label="Open interest" hint="via CoinGecko">
          {leg.openInterestUsd === null ? DASH : formatCompactUsd(leg.openInterestUsd)}
        </Figure>
        <Figure label="24h volume" hint="via CoinGecko">
          {leg.volume24hUsd === null ? DASH : formatCompactUsd(leg.volume24hUsd)}
        </Figure>
        <Figure label="Entry and exit liquidity" hint="Bid-ask spread · via CoinGecko">
          {leg.spreadPercent === null ? DASH : `${leg.spreadPercent.toFixed(3)}%`}
        </Figure>
        <Figure label="Taker fee" hint={leg.takerFeeBps === null ? "Not verified by FundFlow" : `${venue.name} fee schedule`}>
          {leg.takerFeeBps === null ? DASH : formatBps(leg.takerFeeBps)}
        </Figure>
        <Figure label="Funding history" hint="Stored hourly">
          {formatInteger(leg.historyHours)} of {formatInteger(STEADY_HISTORY_HOURS)} h
        </Figure>
      </dl>
      {leg.lowPrecision && <p className="mt-1 text-xs text-warning">{venue.name} rounds its hourly rates (no finer than ±0.44% APR).</p>}
    </section>
  );
}

/** Each leg against the CoinGecko market median, in neutral words. */
function MedianComparison({ market, route, venues }: { market: ScanMarket; route: Route; venues: VenueLookup }) {
  const { median } = market;
  const legs = [
    { side: "Long", leg: market.legs[route.long] },
    { side: "Short", leg: market.legs[route.short] },
  ] as const;
  return (
    <section aria-label="Cross-venue comparison" className="flex flex-col gap-1 text-[13px]">
      <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Cross-venue comparison</h4>
      {median === null ? (
        <p className="text-muted-foreground">
          No market median: fewer than three ranked venues report funding on {market.asset.symbol}, so there&apos;s nothing to compare against.
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">
            Market median {formatPercent(median.medianApr, { signed: true })} APR across {formatInteger(median.venues)} venues.
          </p>
          <ul className="flex flex-col gap-0.5">
            {legs.map(({ side, leg }) => (
              <li key={side} className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span>
                  {side} on {venueOf(venues, leg.venueId).name}:{" "}
                  <SignedRate value={fundingAprFromHourlyRate(leg.hourlyRate)} neutral className="text-foreground" /> APR
                </span>
                <span className="font-medium">{MEDIAN_LABEL[medianVerdict(leg.hourlyRate, median)]}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <CoinGeckoCredit>Market median, open interest, volume, spreads and prices via</CoinGeckoCredit>
    </section>
  );
}

const LIMITED = <span className="font-sans text-muted-foreground">Limited funding history</span>;

/** The route's spread, history, basis, fees, example and risk, then links to both legs. */
function SelectedRoute({ market, route, venues, titleId }: { market: ScanMarket; route: Route; venues: VenueLookup; titleId: string }) {
  const long = market.legs[route.long];
  const short = market.legs[route.short];
  const longVenue = venueOf(venues, long.venueId);
  const shortVenue = venueOf(venues, short.venueId);
  const { persistence, example7d } = route;
  const share = persistence ? shareOf(persistence.positiveHours, persistence.hours) : null;
  const risks = [...route.failed.map((f) => f.reason), ...route.notHedgeable];
  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-3">
      <h3 id={titleId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
        Long {longVenue.name} · Short {shortVenue.name}
        <span className="text-xs font-normal text-muted-foreground">{ROUTE_TYPE_LABEL[route.type]}</span>
      </h3>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <LegFacts side="Long" leg={long} assetSymbol={market.asset.symbol} venues={venues} />
        <LegFacts side="Short" leg={short} assetSymbol={market.asset.symbol} venues={venues} />
      </div>

      <dl className="divide-y text-[13px]">
        <Figure label="Funding spread / 8h" hint="Short leg minus long leg, both normalised to 8h">
          <SignedRate value={route.spread8h} decimals={RATE_DECIMALS} />
        </Figure>
        <Figure label="Gross APR, per leg" hint="≈ half on total capital at 1×, before fees">
          <span className="inline-flex items-center gap-1.5">
            <SignedRate value={route.grossApr} className="font-semibold" />
            <InfoTip label="About Gross APR">{GROSS_APR_NOTE}</InfoTip>
          </span>
        </Figure>
        <Figure label="Funding persistence" hint={persistence ? "Hours the spread favoured this direction" : undefined}>
          {persistence && share !== null ? (
            <>
              {formatInteger(persistence.positiveHours)} of {formatInteger(persistence.hours)} h ({formatPercent(share, { decimals: 0 })})
            </>
          ) : (
            LIMITED
          )}
        </Figure>
        <Figure label="Funding volatility" hint={route.volatilityApr !== null ? "Std. deviation of the hourly spread, as APR" : undefined}>
          {route.volatilityApr === null ? LIMITED : `±${formatPercent(route.volatilityApr)}`}
        </Figure>
        <Figure label="Price basis" hint="Short price vs long price · via CoinGecko">
          {route.basis === null ? DASH : formatPercent(route.basis, { signed: true, decimals: 2 })}
        </Figure>
        {route.feesBps !== null && (
          <Figure label="Estimated trading fees" hint="Both legs' taker fees, open and close">
            {formatBps(route.feesBps)}
          </Figure>
        )}
      </dl>

      {example7d && (
        <section aria-label="Example" className="rounded-lg border border-dashed px-3 py-2 text-[13px]">
          <h4 className="font-medium">Example: 7 days on $1,000 per leg at today&apos;s spread</h4>
          <dl className="mt-1 grid grid-cols-3 gap-2">
            <div>
              <dt className="text-xs text-muted-foreground">Funding</dt>
              <dd className="font-mono tabular-nums">{formatUsdFine(example7d.fundingUsd, { signed: true })}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Fees</dt>
              <dd className="font-mono tabular-nums">{formatUsdFine(-example7d.feesUsd, { signed: true })}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Net</dt>
              <dd
                className={cn(
                  "font-mono font-semibold tabular-nums",
                  example7d.netUsd > 0 ? "text-positive" : example7d.netUsd < 0 ? "text-destructive" : undefined
                )}
              >
                {formatUsdFine(example7d.netUsd, { signed: true })}
              </dd>
            </div>
          </dl>
          <p className="mt-1 text-xs text-muted-foreground">An example, not a forecast: funding changes every hour. Excludes slippage and borrowing costs.</p>
        </section>
      )}

      <section aria-label="Risk" className="flex flex-col gap-1.5 text-[13px]">
        <div className="flex flex-wrap items-center gap-2">
          <GradeBadge state={route} labels="risk" />
          <span className="text-muted-foreground">{route.summary}</span>
        </div>
        {risks.length > 0 && (
          <ul className="list-disc pl-5 text-muted-foreground">
            {risks.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">Lower risk means fewer warning signs, never no risk.</p>
      </section>

      <MedianComparison market={market} route={route} venues={venues} />

      <div className="flex flex-wrap items-center gap-2 max-sm:[&>a]:flex-1">
        <TradeLink href={long.tradeUrl} srText={`long ${long.symbol} on ${longVenue.name}`}>
          Long on {longVenue.name}
        </TradeLink>
        <TradeLink href={short.tradeUrl} srText={`short ${short.symbol} on ${shortVenue.name}`}>
          Short on {shortVenue.name}
        </TradeLink>
        {short.venueId === "phoenix" && market.earnHedgeable && (
          <Link
            href={earnHref(market.asset.symbol)}
            className="inline-flex min-h-11 items-center px-1 text-sm font-medium text-accent-foreground underline-offset-2 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:basis-full"
          >
            Spot hedge on Earn →
          </Link>
        )}
      </div>
    </section>
  );
}

/** A market's routes: the summary, every eligible route to choose from, and the chosen one in detail. */
export function RouteDetails({
  row,
  venues,
  selectedKey,
  onSelect,
  idPrefix,
}: {
  row: ScanRowView;
  venues: VenueLookup;
  selectedKey: string | undefined;
  onSelect: (routeKey: string) => void;
  /** Keeps ids unique between the desktop table and the phone cards. */
  idPrefix: string;
}) {
  const selected = row.routes.find((r) => r.key === selectedKey) ?? row.best;
  const base = `${idPrefix}-${row.market.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  return (
    <div className="flex flex-col gap-4 text-sm">
      <RouteSummary row={row} />
      <div className="grid grid-cols-1 gap-x-6 gap-y-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        <RouteChoices row={row} venues={venues} selected={selected} onSelect={onSelect} name={`${base}-choice`} />
        <SelectedRoute market={row.market} route={selected} venues={venues} titleId={`${base}-selected`} />
      </div>
    </div>
  );
}
