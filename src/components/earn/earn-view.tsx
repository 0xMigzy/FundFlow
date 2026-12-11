"use client";

import { useMemo, useState } from "react";

import { needsReview, type HoldDays } from "@/components/earn/figures";
import { EarnColumns, EarnHeader, HistorySkeleton } from "@/components/earn/earn-header";
import { FundingHistoryCard } from "@/components/earn/funding-history";
import { MarketCard, MarketCardSkeleton } from "@/components/earn/market-card";
import { OpenPositions } from "@/components/earn/open-positions";
import { ScannerBar, type ScannerControls } from "@/components/earn/scanner-bar";
import { Ticket, TicketSkeleton } from "@/components/earn/ticket";
import { useEarnData } from "@/components/earn/use-earn-data";
import { HedgeDialog, parseAmountUsd } from "@/components/hedge/hedge-dialog";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { useNow } from "@/components/use-polled-data";
import { DEFAULT_SIZE_USD, EXAMPLE_HOLD_DAYS, freshnessBySource, scannerRows, type EarnData } from "@/lib/earn-view";
import { formatInteger } from "@/lib/math";
import { filterRows, type SpotRow } from "@/lib/scanner-model";
import { DEFAULT_LEVERAGE } from "@/lib/venues";

const QUICK_PICKS = 3;

/** The row `coin` names (its token or market symbol, any case), else null. */
function rowFor(rows: readonly SpotRow[], coin: string): SpotRow | null {
  const c = coin.toUpperCase();
  return c ? (rows.find((r) => r.asset.symbol.toUpperCase() === c || r.symbol.toUpperCase() === c) ?? null) : null;
}

/** Earn: the scanner on top, the selected market and its history on the left, the ticket on the right, open positions below. */
export function EarnView({ initial, initialCoin }: { initial: EarnData | null; initialCoin: string }) {
  const earn = useEarnData(initial);
  const data = earn.data;
  const activation = usePhoenixActivation();
  const now = useNow(data?.fetchedAt ?? 0);

  const coinRow = data ? rowFor(data.rows, initialCoin) : null;
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(initialCoin !== "" && data !== null && coinRow === null);
  const [controls, setControls] = useState<ScannerControls>({
    sizeText: formatInteger(DEFAULT_SIZE_USD),
    sizeUsd: DEFAULT_SIZE_USD,
    hold: EXAMPLE_HOLD_DAYS as HoldDays,
    query: coinRow ? "" : initialCoin,
    marketType: "all",
  });
  const [amountText, setAmountText] = useState(formatInteger(DEFAULT_SIZE_USD));
  const amountUsd = parseAmountUsd(amountText);
  const [leverage, setLeverage] = useState(DEFAULT_LEVERAGE);
  const [earning, setEarning] = useState<{ session: number; open: boolean } | null>(null);

  const listed = useMemo(() => scannerRows(data?.rows ?? [], controls.hold), [data, controls.hold]);
  const shown = useMemo(() => filterRows(listed, { query: controls.query, marketType: controls.marketType, watchlist: null }), [listed, controls.query, controls.marketType]);

  // The chosen market; else the one `?coin=` names; else the scanner's top market.
  const row = (data && selectedKey ? data.rows.find((r) => r.key === selectedKey) : null) ?? coinRow ?? listed[0] ?? null;
  // Signing waits on Phoenix's funding and prices; every build fetches fresh quotes and simulates again.
  const stale = data !== null && freshnessBySource(data.freshness, now).market === "stale";

  const select = (r: SpotRow) => {
    setSelectedKey(r.key);
    setScannerOpen(false);
    // Keeps the market in the address bar for sharing without reloading the page.
    window.history.replaceState(null, "", `/earn?coin=${encodeURIComponent(r.asset.symbol)}`);
  };

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5">
      <EarnHeader fetchedAt={data?.fetchedAt ?? null} />

      <ScannerBar
        rows={shown}
        loading={!data}
        controls={controls}
        onControls={(next) =>
          setControls((c) => ({ ...c, ...next, ...(next.sizeText !== undefined && { sizeUsd: parseAmountUsd(next.sizeText) }) }))
        }
        open={scannerOpen}
        onOpenChange={setScannerOpen}
        selectedKey={row?.key ?? null}
        onSelect={select}
      />

      {earn.error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <p>{earn.error}</p>
          <button
            type="button"
            onClick={earn.refresh}
            disabled={earn.refreshing}
            className="inline-flex min-h-11 items-center rounded-md border border-input px-4 font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Try again
          </button>
        </div>
      )}

      {data && !row ? (
        <p className="rounded-lg border bg-card p-5 text-muted-foreground">
          No Phoenix market with a Jupiter token nets a positive return over 7 days right now. Funding changes every hour; check back soon.
        </p>
      ) : (
        <EarnColumns
          card={row ? <MarketCard row={row} amountUsd={amountUsd ?? 0} leverage={leverage} picks={listed.slice(0, QUICK_PICKS)} onPick={select} /> : <MarketCardSkeleton />}
          ticket={
            row ? (
              <Ticket
                row={row}
                amountText={amountText}
                amountUsd={amountUsd}
                onAmount={setAmountText}
                leverage={leverage}
                onLeverage={setLeverage}
                activation={activation}
                onEarn={() => setEarning((e) => ({ session: (e?.session ?? 0) + 1, open: true }))}
              />
            ) : (
              <TicketSkeleton />
            )
          }
          history={row ? <FundingHistoryCard row={row} /> : <HistorySkeleton />}
        />
      )}

      <OpenPositions />

      {earning && row && amountUsd !== null && (
        <HedgeDialog
          key={earning.session}
          row={row}
          amountUsd={amountUsd}
          holdDays={EXAMPLE_HOLD_DAYS}
          leverage={leverage}
          onLeverage={setLeverage}
          review={needsReview(row)}
          stale={stale}
          open={earning.open}
          onOpenChange={(o) => setEarning((e) => (e ? { ...e, open: o } : e))}
        />
      )}
    </div>
  );
}
