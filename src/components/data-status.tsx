import { Suspense } from "react";
import { connection } from "next/server";

import { LiveDot } from "@/components/live-dot";
import { UpdatedAgo } from "@/components/updated-ago";
import { getOtherPerpTickers, getSolanaPerpTickers } from "@/lib/coingecko";
import { formatInteger } from "@/lib/math";
import { VENUES } from "@/lib/venues";

/** Venue count and data age; dashes while loading or when CoinGecko is unavailable. */
function DataStatusText({ venuesLive, fetchedAt }: { venuesLive: number | null; fetchedAt: number | null }) {
  const live = venuesLive !== null && fetchedAt !== null;
  return (
    <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
      <LiveDot live={live} />
      <span>
        <span className="sr-only">Data status: </span>
        <b className="font-medium text-foreground">{venuesLive === null ? "—" : formatInteger(venuesLive)}</b>{" "}
        venues live · updated {fetchedAt === null ? "—" : <UpdatedAgo fetchedAt={fetchedAt} />}
      </span>
    </p>
  );
}

async function LiveDataStatus() {
  await connection();
  let status: { venuesLive: number; fetchedAt: number } | null = null;
  try {
    const [{ tickers, fetchedAt }, other] = await Promise.all([
      getSolanaPerpTickers(),
      // Without the other venues, the Solana ones still count.
      getOtherPerpTickers().catch(() => ({ tickers: [] })),
    ]);
    const live = new Set([...tickers, ...other.tickers].map((t) => t.venueId));
    status = { venuesLive: VENUES.filter((v) => live.has(v.id)).length, fetchedAt };
  } catch {
    // CoinGecko unavailable: keep the dashes.
  }
  return <DataStatusText venuesLive={status?.venuesLive ?? null} fetchedAt={status?.fetchedAt ?? null} />;
}

/** "N venues live · updated 12s ago" from CoinGecko's derivatives tickers. */
export function DataStatus() {
  return (
    <Suspense fallback={<DataStatusText venuesLive={null} fetchedAt={null} />}>
      <LiveDataStatus />
    </Suspense>
  );
}
