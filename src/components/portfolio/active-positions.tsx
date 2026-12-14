"use client";

import { cn } from "cn";
import { ChevronDown, Download, Share2 } from "lucide-react";
import { toast } from "sonner";

import { CoinLogo } from "@/components/market-table";
import { NavLink } from "@/components/nav-link";
import { leverageTone } from "@/components/hedge/hedge-choices";
import {
  BOX,
  Detail,
  downloadHistory,
  Missing,
  openLinks,
  SolscanLinks,
  toneOf,
  type Action,
  type ShareTarget,
} from "@/components/portfolio/parts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { unhedgedMessage } from "@/lib/hedge-flow";
import {
  formatDateTime,
  formatDecimalDays,
  formatLeverage,
  formatMinutes,
  formatPercent,
  formatTokenUsd,
  formatUsd,
  formatUsdFine,
  sumTokenUnits,
  valueUsd,
} from "@/lib/math";
import { positionHistory, type HedgeCard, type UnhedgedSpot } from "@/lib/portfolio";
import type { PortfolioPayload, WithLogo } from "@/lib/portfolio-data";
import { formatHeld, openShareSubject } from "@/lib/share-card";

const heldText = (u: UnhedgedSpot) => formatTokenUsd(sumTokenUnits([u.spotUnits], u.spotDecimals), u.symbol, u.valueUsd);

const riskLabel = (state: string) => {
  const words = state.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Open hedges, then any token bought through FundFlow that no short covers, with its way out. */
export function ActivePositions({
  view,
  expanded,
  onToggle,
  onAction,
  onShare,
}: {
  view: PortfolioPayload;
  expanded: readonly string[];
  onToggle: (symbol: string) => void;
  onAction: (action: Action) => void;
  onShare: (target: ShareTarget) => void;
}) {
  if (view.cards.length === 0 && view.unhedged.length === 0) {
    return (
      <div className={cn(BOX, "flex flex-col items-start gap-1 p-6")}>
        <p className="font-medium">No active positions</p>
        <p className="text-muted-foreground text-pretty">
          Find a market paying funding on{" "}
          <NavLink href="/scan" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4">
            Scan
          </NavLink>{" "}
          and open a hedge from{" "}
          <NavLink href="/earn" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4">
            Earn
          </NavLink>
          .
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {view.cards.map((card) => (
        <PositionCard
          key={card.symbol}
          card={card}
          view={view}
          expanded={expanded.includes(card.symbol)}
          onToggle={() => onToggle(card.symbol)}
          onAction={onAction}
          onShare={onShare}
        />
      ))}
      {view.unhedged.length > 0 && (
        <section aria-labelledby="pf-unhedged" className={BOX}>
          <h3 id="pf-unhedged" className="px-4 pt-3 text-sm font-semibold">
            Not hedged
          </h3>
          {view.unhedged.map((u) => (
            <UnhedgedRow key={`${u.symbol}-${u.state}`} spot={u} onAction={onAction} />
          ))}
        </section>
      )}
    </div>
  );
}

function PositionCard({
  card,
  view,
  expanded,
  onToggle,
  onAction,
  onShare,
}: {
  card: WithLogo<HedgeCard>;
  view: PortfolioPayload;
  expanded: boolean;
  onToggle: () => void;
  onAction: (action: Action) => void;
  onShare: (target: ShareTarget) => void;
}) {
  const { symbol, short } = card;
  const detailsId = `pf-details-${symbol}`;
  const unhealthy = short?.riskState != null && short.riskState !== "healthy";
  const share = openShareSubject(card, view.history);
  const idle = view.idleMarginUsd !== null && view.idleMarginUsd > 0 ? view.idleMarginUsd : null;
  const exportHistory = () => {
    downloadHistory(
      `fundflow-${symbol.toLowerCase()}-position.csv`,
      positionHistory(view.history, { symbol, openSignatures: card.openSignatures, closeSignature: null, openedAt: card.openedAt, closedAt: null })
    );
    toast.success("History exported", { description: `${symbol} position` });
  };

  return (
    <article aria-labelledby={`pf-card-${symbol}`} className={cn(BOX, "flex flex-col")}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pt-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <CoinLogo logo={card.logoUrl} symbol={symbol} />
          <div className="min-w-0">
            <h3 id={`pf-card-${symbol}`} className="flex flex-wrap items-baseline gap-x-2 font-semibold">
              {symbol}
              <span className="text-[13px] font-normal text-muted-foreground">Cash &amp; carry · USDC margin</span>
            </h3>
            <p className="text-xs text-muted-foreground">
              Opened {formatDateTime(card.openedAt)} · held {formatHeld(card.heldSeconds)}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3 max-sm:w-full max-sm:justify-between">
          <Status short={!!short} unhealthy={unhealthy} riskState={short?.riskState ?? null} />
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              className="h-9 max-sm:h-11"
              disabled={!share}
              title={share ? undefined : "Available once both legs are priced"}
              onClick={() => share && onShare({ subject: share, logoUrl: card.logoUrl })}
            >
              <Share2 aria-hidden="true" />
              Share<span className="sr-only"> {symbol} PnL</span>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" className="h-9 max-sm:h-11" />}>
                Manage<span className="sr-only"> {symbol} position</span>
                <ChevronDown aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                {(short || idle !== null) && (
                  <>
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>Position</DropdownMenuLabel>
                      {short && (
                        <DropdownMenuItem
                          className="max-sm:min-h-11"
                          onClick={() => onAction({ kind: "close", symbol })}
                        >
                          Close hedge
                        </DropdownMenuItem>
                      )}
                      {idle !== null && (
                        <DropdownMenuItem className="max-sm:min-h-11" onClick={() => onAction({ kind: "withdraw" })}>
                          Withdraw unused margin ({formatUsdFine(idle)})
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Records</DropdownMenuLabel>
                  <DropdownMenuItem className="max-sm:min-h-11" onClick={exportHistory}>
                    <Download aria-hidden="true" />
                    Export history (CSV)
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button variant="ghost" size="icon" className="max-sm:size-11" aria-expanded={expanded} aria-controls={detailsId} onClick={onToggle}>
              <ChevronDown aria-hidden="true" className={cn("size-4 transition-transform duration-200 ease-out motion-reduce:transition-none", expanded && "rotate-180")} />
              <span className="sr-only">
                {expanded ? "Hide" : "View"} {symbol} details
              </span>
            </Button>
          </div>
        </div>
      </div>

      <dl className="grid grid-cols-6 gap-x-4 gap-y-3 px-4 py-3 max-lg:grid-cols-3 max-sm:grid-cols-2">
        <Detail term="Net PnL (unrealised)" tone={toneOf(card.netPnlUsd)}>
          <span className="text-base font-semibold">
            {card.netPnlUsd === null ? <Missing reason="A price or the short is missing" /> : formatUsdFine(card.netPnlUsd, { signed: true })}
          </span>
          <span className="block text-xs text-muted-foreground">
            {card.netReturn === null ? "ROC once priced" : `${formatPercent(card.netReturn, { signed: true, decimals: 2 })} ROC`}
          </span>
        </Detail>
        <Detail term="Funding earned" tone={toneOf(short?.fundingUsd ?? null)}>
          <span className="text-base font-semibold">{short ? formatUsdFine(short.fundingUsd, { signed: true }) : "—"}</span>
          <span className="block text-xs text-muted-foreground">
            {card.nextPaymentUsd === null ? "No payment due" : `Next ${formatUsdFine(card.nextPaymentUsd, { signed: true })} in ${formatMinutes(card.nextPaymentInSeconds)}`}
          </span>
        </Detail>
        <Detail term="Price PnL (both legs)" tone={toneOf(card.pricePnlUsd)}>
          <span className="text-base font-semibold">{card.pricePnlUsd === null ? "—" : formatUsdFine(card.pricePnlUsd, { signed: true })}</span>
          <span className="block text-xs text-muted-foreground">Fees {formatUsdFine(-card.feesUsd)}</span>
        </Detail>
        <Detail term="Capital">
          <span className="text-base font-semibold">{formatUsd(card.capitalUsd)}</span>
          <span className="block text-xs text-muted-foreground">
            {formatUsd(card.spot.costUsd)} spot + {formatUsd(card.marginUsd)} margin
          </span>
        </Detail>
        <Detail term="Leverage">
          <span className={cn("text-base font-semibold", card.leverage !== null && leverageTone(Math.round(card.leverage)))}>
            {card.leverage === null ? <Missing reason="No Phoenix margin" /> : formatLeverage(card.leverage)}
          </span>
          <span className="block text-xs text-muted-foreground">
            {card.liquidationRise === null || !short?.liquidationUsd
              ? "Liquidation unknown"
              : `Liq. ${formatUsd(short.liquidationUsd)} (${formatPercent(card.liquidationRise, { signed: true, decimals: 0 })})`}
          </span>
        </Detail>
        <Detail term="Size">
          <span className="text-base font-semibold">
            {formatTokenUsd(card.spot.units, symbol, card.spot.valueUsd)}
          </span>
          <span className="block text-xs text-muted-foreground">
            {short ? (
              `Short ${formatTokenUsd(short.size, `${symbol}-PERP`, short.markUsd === null ? null : valueUsd(short.size, short.markUsd))}`
            ) : (
              <span className="text-warning">No Phoenix short</span>
            )}
          </span>
        </Detail>
      </dl>

      {expanded && (
        <div id={detailsId} className="flex flex-col gap-3 border-t bg-muted/30 px-4 py-3 animate-in fade-in slide-in-from-top-1 duration-200">
          <dl className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-x-4 gap-y-3">
            <Detail term="Spot · Jupiter" tone={toneOf(card.spot.pnlUsd)}>
              {formatTokenUsd(card.spot.units, symbol, card.spot.costUsd)} → {card.spot.valueUsd === null ? "—" : formatUsdFine(card.spot.valueUsd)}
              {card.spot.pnlUsd !== null && ` · ${formatUsdFine(card.spot.pnlUsd, { signed: true })}`}
            </Detail>
            <Detail term="Perpetual · Phoenix" tone={toneOf(short?.pnlUsd ?? null)}>
              {short ? (
                <>
                  Short {formatTokenUsd(short.size, `${symbol}-PERP`, valueUsd(short.size, short.entryUsd))} · {formatUsd(short.entryUsd)} →{" "}
                  {short.markUsd === null ? "—" : formatUsd(short.markUsd)}
                  {short.pnlUsd !== null && ` · ${formatUsdFine(short.pnlUsd, { signed: true })}`}
                </>
              ) : (
                "No open short"
              )}
            </Detail>
            <Detail term="Collateral (USDC margin)">{formatUsdFine(card.marginUsd)}</Detail>
            <Detail term="Trading fees">{formatUsdFine(-card.feesUsd)}</Detail>
            <Detail term="Funding pays back fees in">
              {card.breakEvenDays === null ? "Never at today's rate" : card.breakEvenDays === 0 ? "Paid back" : formatDecimalDays(card.breakEvenDays)}
            </Detail>
            <Detail term="Yearly return so far">{card.returnOnCapital === null ? "Shown after a full day" : `${formatPercent(card.returnOnCapital)} a year after fees`}</Detail>
            <Detail term="Net delta">
              {card.netDeltaUnits >= 0 ? "+" : "−"}
              {formatTokenUsd(Math.abs(card.netDeltaUnits), symbol, card.netDeltaUsd === null ? null : Math.abs(card.netDeltaUsd))}
            </Detail>
            <Detail term="Margin health" tone={unhealthy ? "text-warning" : undefined}>
              {short?.riskState ? riskLabel(short.riskState) : "—"}
            </Detail>
          </dl>
          <div className="flex flex-wrap gap-x-4">
            <SolscanLinks context={symbol} links={openLinks(card)} />
          </div>
        </div>
      )}
    </article>
  );
}

function Status({ short, unhealthy, riskState }: { short: boolean; unhealthy: boolean; riskState: string | null }) {
  const warn = !short || unhealthy;
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[13px] font-medium", warn ? "text-warning" : "text-muted-foreground")}>
      <span aria-hidden="true" className={cn("size-2 rounded-full", warn ? "bg-warning" : "bg-positive")} />
      {!short ? "Not hedged" : unhealthy && riskState ? `Open · margin ${riskLabel(riskState).toLowerCase()}` : "Open"}
    </span>
  );
}

/** A coin an earlier two-signature hedge left without a short (legacy records only), with its way out: sold for USDC in one transaction. */
function UnhedgedRow({ spot, onAction }: { spot: WithLogo<UnhedgedSpot>; onAction: (action: Action) => void }) {
  const held = heldText(spot);
  const { symbol } = spot;
  return (
    <article aria-label={`${symbol} without a short`} className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 first-of-type:border-t-0">
      <div className="flex-[1_1_280px]">
        <h4 className="flex flex-wrap items-center gap-x-2 text-base font-semibold">
          <CoinLogo logo={spot.logoUrl} symbol={symbol} size={20} />
          {held}
          <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-warning">
            <span aria-hidden="true" className="size-2 rounded-full bg-warning" />
            Not hedged
          </span>
        </h4>
        <p className="mt-0.5 text-sm text-pretty">{unhedgedMessage(spot.state, held)}</p>
      </div>
      <Button variant="outline" className="h-11 max-sm:w-full" onClick={() => onAction({ kind: "close", symbol, sale: true })}>
        Sell for USDC<span className="sr-only"> {held}</span>
      </Button>
    </article>
  );
}
