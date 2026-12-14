"use client";

import { cn } from "cn";
import { Download, Ellipsis, Share2 } from "lucide-react";
import { toast } from "sonner";

import { MarketCell, ROW, TABLE, TD, TH, TwoLine } from "@/components/market-table";
import { BOX, downloadHistory, TOKEN_DECIMALS_SHOWN, toneOf, type ShareTarget } from "@/components/portfolio/parts";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { solscanTransactionUrl } from "@/lib/hedge-flow";
import { formatDateTime, formatPercent, formatTokenAmount, formatUsd, formatUsdFine } from "@/lib/math";
import { positionHistory, type ClosedPosition } from "@/lib/portfolio";
import type { PortfolioPayload, WithLogo } from "@/lib/portfolio-data";
import { closedShareSubject, formatHeld } from "@/lib/share-card";

const NUM = "sm:text-right";
const tokens = (n: number) => formatTokenAmount(n, TOKEN_DECIMALS_SHOWN);

/** Positions FundFlow closed for the wallet, newest first, with what each realised. */
export function ClosedPositions({ view, onShare }: { view: PortfolioPayload; onShare: (target: ShareTarget) => void }) {
  if (view.closedPositions.length === 0) {
    return (
      <div className={cn(BOX, "flex flex-col gap-1 p-6")}>
        <p className="font-medium">No closed positions</p>
        <p className="text-muted-foreground text-pretty">Positions you close with FundFlow show here with what they realised: both legs, funding and fees.</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className={cn(BOX, "overflow-x-auto")}>
        <table className={cn(TABLE, "min-w-[1000px]")}>
          <caption className="sr-only">Closed positions: the spot bought on Jupiter and sold back, the short on Phoenix and bought back, funding and fees.</caption>
          <thead>
            <tr>
              <th scope="col" className={TH}>
                Position
              </th>
              <th scope="col" className={TH}>
                Held
              </th>
              <th scope="col" className={cn(TH, "text-right")}>
                Spot · Jupiter
              </th>
              <th scope="col" className={cn(TH, "text-right")}>
                Perpetual · Phoenix
              </th>
              <th scope="col" className={cn(TH, "text-right")}>
                Funding
              </th>
              <th scope="col" className={cn(TH, "text-right")}>
                Fees
              </th>
              <th scope="col" className={cn(TH, "text-right")}>
                Net PnL (realised)
              </th>
              <th scope="col" className={TH}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {view.closedPositions.map((p) => (
              <ClosedRow key={p.closeSignature} position={p} view={view} onShare={onShare} />
            ))}
          </tbody>
        </table>
      </div>
      {view.realisedPending > 0 && (
        <p className="text-[13px] text-muted-foreground">Pending: Phoenix hasn&apos;t reported that position&apos;s funding yet. Its net PnL leaves funding out until it does.</p>
      )}
    </div>
  );
}

function ClosedRow({ position: p, view, onShare }: { position: WithLogo<ClosedPosition>; view: PortfolioPayload; onShare: (target: ShareTarget) => void }) {
  const exportHistory = () => {
    downloadHistory(
      `fundflow-${p.symbol.toLowerCase()}-closed-${p.closedAt}.csv`,
      positionHistory(view.history, { symbol: p.symbol, openSignatures: p.openSignatures, closeSignature: p.closeSignature, openedAt: p.openedAt, closedAt: p.closedAt })
    );
    toast.success("History exported", { description: `${p.symbol} position closed ${formatDateTime(p.closedAt)}` });
  };
  const links = [
    ...p.openSignatures.map((s, i) => ({ signature: s, label: p.openSignatures.length > 1 ? `Buy ${i + 1}` : "Buy" })),
    ...p.shortSignatures.filter((s) => !p.openSignatures.includes(s)).map((s, i) => ({ signature: s, label: p.shortSignatures.length > 1 ? `Short ${i + 1}` : "Short" })),
    { signature: p.closeSignature, label: p.status === "soldBack" ? "Sale" : "Buy-back" },
    ...(p.spotSignature && p.spotSignature !== p.closeSignature ? [{ signature: p.spotSignature, label: "Sale" }] : []),
  ];
  return (
    <tr className={ROW}>
      <td className={cn(TD, "row-full pr-6")}>
        <span className="flex flex-col gap-0.5">
          <MarketCell logo={p.logoUrl} symbol={p.symbol} />
          <span className="pl-[34px] text-xs text-muted-foreground">{p.status === "soldBack" ? "Sold back without a short" : "Closed"}</span>
        </span>
      </td>
      <td data-label="Held" className={TD}>
        <TwoLine main={formatHeld(p.heldSeconds)} sub={`${formatDateTime(p.openedAt)} → ${formatDateTime(p.closedAt)}`} />
      </td>
      <td data-label="Spot · Jupiter" className={cn(TD, NUM)}>
        <TwoLine
          className="sm:items-end"
          main={formatUsdFine(p.spot.pnlUsd, { signed: true })}
          tone={toneOf(p.spot.pnlUsd)}
          sub={`${tokens(p.spot.units)} ${p.symbol}: ${formatUsdFine(p.spot.costUsd)} → ${formatUsdFine(p.spot.proceedsUsd)}`}
        />
      </td>
      <td data-label="Perpetual · Phoenix" className={cn(TD, NUM)}>
        {p.short ? (
          <TwoLine
            className="sm:items-end"
            main={formatUsdFine(p.short.pnlUsd, { signed: true })}
            tone={toneOf(p.short.pnlUsd)}
            sub={`Short ${tokens(p.short.size)}: ${formatUsd(p.short.entryUsd)} → ${formatUsd(p.short.exitUsd)}`}
          />
        ) : (
          <TwoLine className="sm:items-end" main="—" sub="No short" />
        )}
      </td>
      <td data-label="Funding" className={cn(TD, NUM)}>
        {p.fundingUsd === null ? (
          <TwoLine className="sm:items-end" main={<span className="text-warning">Pending</span>} sub="Not reported by Phoenix yet" />
        ) : (
          <TwoLine className="sm:items-end" main={formatUsdFine(p.fundingUsd, { signed: true })} tone={toneOf(p.fundingUsd)} sub={p.short ? "Settled by Phoenix" : "No short, no funding"} />
        )}
      </td>
      <td data-label="Fees" className={cn(TD, NUM)}>
        <TwoLine className="sm:items-end" main={<span className="whitespace-nowrap">{formatUsdFine(-p.feesUsd)}</span>} sub="Open and close" />
      </td>
      <td data-label="Net PnL (realised)" className={cn(TD, NUM)}>
        <TwoLine
          className="sm:items-end"
          main={
            <>
              {formatUsdFine(p.netPnlUsd, { signed: true })}
              {p.fundingPending && <span className="text-xs font-normal text-warning"> excl. funding</span>}
            </>
          }
          tone={toneOf(p.netPnlUsd)}
          sub={`${p.netReturn === null ? "—" : formatPercent(p.netReturn, { signed: true, decimals: 2 })} on ${formatUsd(p.capitalUsd)}`}
        />
      </td>
      <td className={cn(TD, "row-full")}>
        <span className="flex items-center justify-end gap-1 max-sm:justify-stretch max-sm:[&>button:first-child]:flex-1">
          <Button variant="outline" className="h-9 max-sm:h-11" onClick={() => onShare({ subject: closedShareSubject(p, view.history), logoUrl: p.logoUrl })}>
            <Share2 aria-hidden="true" />
            Share<span className="sr-only"> PnL of the {p.symbol} position closed {formatDateTime(p.closedAt)}</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="max-sm:size-11" />}>
              <Ellipsis aria-hidden="true" />
              <span className="sr-only">More for the {p.symbol} position closed {formatDateTime(p.closedAt)}</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Records</DropdownMenuLabel>
                <DropdownMenuItem className="max-sm:min-h-11" onClick={exportHistory}>
                  <Download aria-hidden="true" />
                  Export history (CSV)
                </DropdownMenuItem>
                {links.map(({ signature, label }) => (
                  <DropdownMenuItem
                    key={signature}
                    className="max-sm:min-h-11"
                    render={<a href={solscanTransactionUrl(signature)} target="_blank" rel="noopener noreferrer" />}
                  >
                    {label} on Solscan<span aria-hidden="true">&nbsp;↗</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </td>
    </tr>
  );
}
