import { MarketCardSkeleton } from "@/components/earn/market-card";
import { TicketSkeleton } from "@/components/earn/ticket";
import { DataStatus, PageHeader } from "@/components/page-header";
import { SOURCE_EXPECTED_MS } from "@/lib/earn-view";

/** "Delayed since" once Phoenix's market data is older than its delayed limit (earn-view freshnessOf). */
const STALE_AFTER_MS = Math.max(5 * 60_000, 5 * SOURCE_EXPECTED_MS.market);

/** Earn's page header; `fetchedAt` null while the data loads. */
export function EarnHeader({ fetchedAt }: { fetchedAt: number | null }) {
  return (
    <PageHeader
      title="Earn"
      subtitle="Buy on Jupiter, short on Phoenix, earn the funding."
      status={<DataStatus fetchedAt={fetchedAt} staleAfterMs={STALE_AFTER_MS} label="Phoenix perps" />}
    />
  );
}

/** Two columns on desktop (card and history left, ticket right); on phones: card, ticket, history. */
export function EarnColumns({ card, ticket, history }: { card: React.ReactNode; ticket: React.ReactNode; history: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(340px,1fr)]">
      <div className="lg:col-start-1 lg:row-start-1">{card}</div>
      <div className="lg:col-start-2 lg:row-span-2 lg:row-start-1">{ticket}</div>
      <div className="lg:col-start-1 lg:row-start-2">{history}</div>
    </div>
  );
}

/** The funding history card's box while Earn loads. */
export function HistorySkeleton() {
  return <div aria-hidden="true" className="h-[370px] rounded-lg border bg-card" />;
}

/** Earn while its data loads: the same boxes at the same sizes as the loaded page. */
export function EarnSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5">
      <EarnHeader fetchedAt={null} />
      <div aria-hidden="true" className="min-h-16 rounded-lg border bg-card" />
      <EarnColumns card={<MarketCardSkeleton />} ticket={<TicketSkeleton />} history={<HistorySkeleton />} />
    </div>
  );
}
