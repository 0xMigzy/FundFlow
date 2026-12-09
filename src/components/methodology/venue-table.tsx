import { VenueIcon } from "@/components/venue-icon";
import { getExchangeLogos } from "@/lib/coingecko";
import { formatBps, formatInteger } from "@/lib/math";
import { VENUE_TYPE_LABEL, VENUES, type Venue } from "@/lib/venues";

function intervalText(v: Venue): string {
  const spec = v.interval;
  if (spec.kind === "fixed") return `Every ${formatInteger(spec.hours)}h`;
  if (spec.kind === "perMarket") {
    return spec.defaultHours ? `Per market (${formatInteger(spec.defaultHours)}h unless listed), read hourly` : "Per market, read hourly";
  }
  return "Unverified";
}

function SourceLink({ href, what, venue }: { href: string; what: string; venue: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-4 sm:min-h-0">
      Source<span className="sr-only">: {venue} {what} (opens in a new tab)</span>
      <span aria-hidden="true">&nbsp;↗</span>
    </a>
  );
}

/** Every venue FundFlow scans, with its icon, funding interval and taker fee and their sources. */
export function VenueTable({ logos }: { logos: Record<string, string> }) {
  return (
    <div role="region" aria-label="Venues FundFlow scans" tabIndex={0} className="relative overflow-x-auto">
      <table className="table-cards table-cards-flat w-full min-w-[720px] border-collapse text-sm">
        <thead>
          <tr className="border-b text-left">
            <th scope="col" className="py-2.5 pr-2 font-medium whitespace-nowrap">
              Venue
            </th>
            <th scope="col" className="px-2 py-2.5 font-medium whitespace-nowrap">
              Type
            </th>
            <th scope="col" className="px-2 py-2.5 font-medium whitespace-nowrap">
              Funding interval
            </th>
            <th scope="col" className="py-2.5 pl-2 font-medium whitespace-nowrap">
              Taker fee
            </th>
          </tr>
        </thead>
        <tbody>
          {VENUES.map((v) => (
            <tr key={v.id} className="border-t">
              <td className="row-full py-3 pr-2 align-top">
                <span className="flex items-center gap-2 font-medium">
                  <VenueIcon name={v.name} logo={logos[v.id] ?? null} />
                  {v.name}
                </span>
              </td>
              <td data-label="Type" className="px-2 py-3 align-top text-muted-foreground">
                {VENUE_TYPE_LABEL[v.type]}
              </td>
              <td data-label="Funding interval" className="px-2 py-3 align-top">
                {intervalText(v)} · <SourceLink href={v.intervalSource} what="funding interval" venue={v.name} />
              </td>
              <td data-label="Taker fee" className="py-3 pl-2 align-top">
                {formatBps(v.takerFeeBps)} · <SourceLink href={v.takerFeeSource} what="taker fee" venue={v.name} />
                {v.feeNote && <div className="mt-0.5 text-xs text-muted-foreground">{v.feeNote}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The table with CoinGecko's venue logos; first letters if CoinGecko doesn't answer. */
export async function VenueTableWithLogos() {
  let logos: Record<string, string> = {};
  try {
    logos = await getExchangeLogos();
  } catch (error) {
    console.error("Venue logos unavailable:", error instanceof Error ? error.message : error);
  }
  return <VenueTable logos={logos} />;
}
