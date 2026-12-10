"use client";

import { useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { cn } from "cn";

import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { HedgeButton, ONE_CLICK_READY } from "@/components/hedge/hedge-button";
import { HedgeDialog } from "@/components/hedge/hedge-dialog";
import { usePhoenixActivation } from "@/components/hedge/use-phoenix-activation";
import { RemoteLogo } from "@/components/remote-logo";
import { EmptyResults, TD, TH } from "@/components/scanner/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { Holding, HoldingsView } from "@/lib/holdings";
import { formatCompactUsd, formatInteger, formatPercent, formatTokenAmountShort, formatUsd } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { HOLD_DAYS } from "@/lib/venues";

type Loaded = { wallet: string } & ({ view: HoldingsView } | { error: string } | { hidden: true });

/** /api/holdings' answer, or null for anything else. */
function asHoldingsView(body: unknown): HoldingsView | null {
  if (typeof body !== "object" || body === null) return null;
  if (!("holdings" in body && Array.isArray(body.holdings) && "rows" in body && typeof body.rows === "object")) return null;
  // Our own route's typed payload (src/lib/holdings.ts).
  return body as HoldingsView;
}

/** "Hedge what you hold": the connected wallet's tokens and the hedge Phoenix offers on each. Nothing without a wallet. */
export function HedgeHoldings() {
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!wallet) return;
    const controller = new AbortController();
    fetch("/api/holdings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet }),
      signal: controller.signal,
    })
      .then(async (res) => {
        const body: unknown = await res.json().catch(() => null);
        const view = asHoldingsView(body);
        // The CoinGecko key or plan doesn't cover wallet data: no section at all.
        const plan = typeof body === "object" && body !== null && "plan" in body && body.plan === true;
        setLoaded(
          plan
            ? { wallet, hidden: true }
            : res.ok && view
              ? { wallet, view }
              : { wallet, error: res.status === 429 ? "Too many requests. Try again in a minute." : "CoinGecko or Phoenix isn't answering right now." }
        );
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoaded({ wallet, error: "Couldn't reach FundFlow." });
        if (!(error instanceof DOMException)) console.error("Holdings failed:", error);
      });
    return () => controller.abort();
  }, [wallet, reload]);

  if (!wallet) return null;
  const current = loaded?.wallet === wallet ? loaded : null;
  if (current && "hidden" in current) return null;

  return (
    <section aria-labelledby="holdings-title" className="flex">
      <Card className="flex-1">
        <CardHeader>
          <CardTitle render={<h2 id="holdings-title" />}>Hedge what you hold</CardTitle>
          <CardDescription>
            Tokens in your wallet Phoenix can hedge without buying anything: keep them and short their perp. Return on capital is
            yearly, after Phoenix fees, over a {formatInteger(HOLD_DAYS)}-day hold.
          </CardDescription>
          <CoinGeckoCredit>Wallet data via</CoinGeckoCredit>
        </CardHeader>
        <CardContent className="px-0">
          {!current ? (
            <HoldingsSkeleton />
          ) : "error" in current ? (
            <div role="alert" className="flex flex-col items-start gap-3 px-6">
              <p>{current.error}</p>
              <Button
                variant="outline"
                className="h-11"
                onClick={() => {
                  setLoaded(null);
                  setReload((n) => n + 1);
                }}
              >
                Try again
              </Button>
            </div>
          ) : current.view.holdings.length === 0 ? (
            <div className="px-6">
              <EmptyResults>No tokens worth $1 or more in this wallet.</EmptyResults>
            </div>
          ) : (
            <HoldingsTable view={current.view} />
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function HoldingsSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-[18px] px-6">
      <span className="sr-only" role="status">
        Loading your wallet from CoinGecko
      </span>
      {[0, 1, 2].map((i) => (
        <div key={i} aria-hidden="true" className="flex items-center gap-4">
          <Skeleton className="size-6 rounded-full" />
          <Skeleton className="h-3.5 w-[18%]" />
          <Skeleton className="h-3.5 w-[14%]" />
          <Skeleton className="h-3.5 flex-1" />
          <Skeleton className="h-8 w-24 rounded-lg" />
        </div>
      ))}
    </div>
  );
}

function HoldingsTable({ view }: { view: HoldingsView }) {
  const activation = usePhoenixActivation();
  // One dialog for the table; `session` gives each opening a fresh quote.
  const [hedge, setHedge] = useState<{ row: SpotRow; holding: Holding; margin: string; session: number; open: boolean } | null>(null);

  return (
    <>
      <div role="region" aria-label="Your tokens" tabIndex={0} className="overflow-x-auto">
        <table className="table-cards w-full min-w-[900px] border-collapse text-[15px]">
          <caption className="sr-only">Tokens in your wallet worth $1 or more, the ones Phoenix can hedge first.</caption>
          <thead>
            <tr className="border-b text-sm">
              <th scope="col" className={cn(TH, "pl-6")}>
                Token
              </th>
              <th scope="col" className={cn(TH, "text-right")}>
                Return on capital
              </th>
              <th scope="col" className={cn(TH, "text-right")}>
                Amount
              </th>
              <th scope="col" className={cn(TH, "text-right")}>
                Value
              </th>
              <th scope="col" className={cn(TH, "text-right")}>
                Exit liquidity
              </th>
              <th scope="col" className={TH}>
                Suggested hedge
              </th>
              <th scope="col" className={cn(TH, "pr-6 text-right")}>
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {view.holdings.map((h) => {
              const row = h.hedge ? view.rows[h.hedge.rowKey] : undefined;
              return (
                <tr key={h.mint} className="border-t">
                  <td className="row-full py-3.5 pl-6">
                    <div className="flex items-center gap-2">
                      {h.image ? (
                        <RemoteLogo src={h.image} size={24} />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border bg-muted text-xs font-semibold"
                        >
                          {h.symbol[0]}
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className="font-semibold">{h.symbol}</div>
                        <div className="truncate text-xs text-muted-foreground">{h.name}</div>
                      </div>
                    </div>
                  </td>
                  <td data-label="Return on capital" className={cn(TD, "text-right")}>
                    {h.hedge?.returnOnCapital == null ? (
                      <span className="text-muted-foreground">
                        <span aria-hidden="true">—</span>
                        <span className="sr-only">None</span>
                      </span>
                    ) : (
                      <>
                        <div className={cn("font-mono font-semibold", h.hedge.returnOnCapital < 0 ? "text-destructive" : "text-positive")}>
                          {formatPercent(h.hedge.returnOnCapital, { signed: true })}
                        </div>
                        <div className="text-xs text-muted-foreground">on {formatUsd(h.hedge.capitalUsd)}</div>
                      </>
                    )}
                  </td>
                  <td data-label="Amount" className={cn(TD, "text-right font-mono")}>
                    {formatTokenAmountShort(h.amount)}
                  </td>
                  <td data-label="Value" className={cn(TD, "text-right font-mono")}>
                    {formatUsd(h.valueUsd)}
                  </td>
                  <td data-label="Exit liquidity" className={cn(TD, "text-right")}>
                    {h.exitLiquidityUsd === null ? (
                      <span className="text-muted-foreground">
                        <span aria-hidden="true">—</span>
                        <span className="sr-only">No pools reported</span>
                      </span>
                    ) : (
                      <>
                        <div className="font-mono">{formatCompactUsd(h.exitLiquidityUsd)}</div>
                        <div className="text-xs text-muted-foreground">via CoinGecko</div>
                      </>
                    )}
                  </td>
                  <td data-label="Suggested hedge" className={cn(TD, "row-full sm:max-w-[320px]")}>
                    {h.hedge ? (
                      <>
                        <div className="text-pretty">{h.hedge.text}</div>
                        <div className="text-xs text-muted-foreground">
                          {h.hedge.margin === "USDC"
                            ? `Adds ${formatUsd(h.hedge.usdcUsd)} in USDC as margin`
                            : `Adds a ${formatUsd(h.hedge.usdcUsd)} USDC top-up`}
                        </div>
                      </>
                    ) : (
                      <span className="text-muted-foreground">{h.reason}</span>
                    )}
                  </td>
                  <td className="row-full row-action py-3.5 pr-6 text-right">
                    {ONE_CLICK_READY && h.hedge && row && !h.hedge.buildable && (
                      <span className="text-sm text-muted-foreground">Opens after mainnet test</span>
                    )}
                    {ONE_CLICK_READY && h.hedge?.buildable && row && (
                      <div className="flex justify-end max-sm:[&>*]:flex-1">
                        <HedgeButton
                          symbol={h.symbol}
                          activation={activation}
                          disabled={false}
                          onHedge={() =>
                            setHedge((d) => ({ row, holding: h, margin: h.hedge!.margin, session: (d?.session ?? 0) + 1, open: true }))
                          }
                        />
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {hedge && (
        <HedgeDialog
          key={hedge.session}
          row={hedge.row}
          amountUsd={hedge.holding.valueUsd}
          margin={hedge.margin}
          hold={{ mint: hedge.holding.mint, units: hedge.holding.units, decimals: hedge.holding.decimals, symbol: hedge.holding.symbol }}
          open={hedge.open}
          onOpenChange={(open) => setHedge((d) => (d ? { ...d, open } : d))}
        />
      )}
    </>
  );
}
