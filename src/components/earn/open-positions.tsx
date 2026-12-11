"use client";

import Link from "next/link";
import { useWallet } from "@solana/wallet-adapter-react";

import { useJson } from "@/components/earn/use-json";
import { TwoLine } from "@/components/market-table";
import { Skeleton } from "@/components/ui/skeleton";
import { formatInteger, formatLeverage, formatPercent, formatUsd } from "@/lib/math";
import type { HedgeCard, PortfolioView } from "@/lib/portfolio";

/** /api/portfolio's open hedges, or null for anything else. */
function parseCards(body: unknown): HedgeCard[] | null {
  if (typeof body !== "object" || body === null || !("cards" in body) || !Array.isArray(body.cards)) return null;
  // Our own route's typed payload (src/lib/portfolio.ts).
  return (body as PortfolioView).cards;
}

/** The connected wallet's open hedges, compactly; Portfolio has the rest. */
export function OpenPositions() {
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const cards = useJson(wallet ? `/api/portfolio?wallet=${wallet}` : null, parseCards);
  const list = cards.status === "ready" ? cards.data : null;

  return (
    <section aria-labelledby="open-positions-title" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="open-positions-title" className="text-lg font-semibold">
          Open positions
        </h2>
        {list && <span className="text-[13px] text-muted-foreground tabular-nums">{formatInteger(list.length)} open</span>}
      </div>
      <div className="rounded-lg border bg-card">
        {cards.status === "idle" ? (
          <Empty>No open positions. Connect your wallet to see your hedges.</Empty>
        ) : cards.status === "loading" ? (
          <div aria-hidden="true" className="p-4">
            <Skeleton className="h-10 w-full" />
          </div>
        ) : cards.status === "error" ? (
          <Empty>Your positions couldn&apos;t load right now. Portfolio has them too.</Empty>
        ) : cards.data.length === 0 ? (
          <Empty>No open positions yet.</Empty>
        ) : (
          <ul className="divide-y">
            {cards.data.map((c) => (
              <li key={c.symbol}>
                <Link
                  href="/portfolio"
                  className="grid min-h-14 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-4 px-4 py-2 text-sm outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:grid-cols-2"
                >
                  <TwoLine main={c.symbol} sub={c.leverage === null ? "Spot + short" : `Spot + short · ${formatLeverage(c.leverage)}`} />
                  <TwoLine
                    className="text-right"
                    main={formatUsd(c.capitalUsd)}
                    sub={c.liquidationRise !== null ? `${formatPercent(c.liquidationRise, { decimals: 0 })} to liquidation` : "Capital"}
                  />
                  <TwoLine
                    className="text-right max-sm:col-span-2 max-sm:text-left"
                    main={c.netPnlUsd === null ? "—" : formatUsd(c.netPnlUsd, { signed: true })}
                    tone={c.netPnlUsd === null ? undefined : c.netPnlUsd < 0 ? "text-destructive" : "text-positive"}
                    sub={`Funding ${formatUsd(c.short?.fundingUsd ?? 0)}`}
                  />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="flex min-h-14 items-center px-4 py-3 text-sm text-muted-foreground">{children}</p>;
}
