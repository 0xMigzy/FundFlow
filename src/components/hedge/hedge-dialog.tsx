"use client";

import { useState } from "react";

import { Estimates } from "@/components/hedge/hedge-estimates";
import { limitReason, plan, reviewReasons } from "@/components/hedge/hedge-plan";
import { Confirmations, OpenShortPreview, OpenSpotPreview, SellPreview } from "@/components/hedge/hedge-preview";
import { TokenTitle, TwoStepDialog } from "@/components/hedge/two-step-dialog";
import { Button } from "@/components/ui/button";
import { formatLeverage, MAX_HEDGE_LEVERAGE } from "@/lib/math";
import type { FlowState, HedgeStep } from "@/lib/hedge-flow";
import type { SpotRow } from "@/lib/scanner-model";
import { LEVERAGE_OPTIONS } from "@/lib/venues";

/** "1,000" → 1000; null unless a positive amount up to $10M. */
export function parseAmountUsd(text: string): number | null {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT_USD ? n : null;
}

const MAX_AMOUNT_USD = 10_000_000;

export const OPEN_DESCRIPTION = "Two quick signatures: buy on Jupiter, then short on Phoenix. FundFlow checks both with CoinGecko data before you sign.";

const OPEN_SIGN_LABEL: Record<HedgeStep, string> = {
  openSpot: "Earn",
  openShort: "Retry short",
  closeShort: "Close",
  closeSpot: "Sell back to USDC",
  withdraw: "Withdraw",
};

/** What an open flow ends with: a hedge, or the token sold back to USDC. */
export function openDone(state: FlowState, symbol: string): string {
  return state.landed.some((l) => l.step === "closeSpot")
    ? `Sold back to USDC. Nothing is open on ${symbol}.`
    : `Done: you hold ${symbol} and its short on Phoenix. It's in your Portfolio.`;
}

/**
 * Earn: the Earn ticket's amount and leverage → buy on Jupiter (signature 1) → short on Phoenix (signature 2).
 * The ticket holds the choices; a refusal over leverage offers a lower one through `onLeverage`.
 */
export function HedgeDialog({
  row,
  amountUsd,
  holdDays,
  leverage,
  onLeverage,
  review = false,
  stale = false,
  open,
  onOpenChange,
}: {
  row: SpotRow;
  amountUsd: number;
  /** The example hold (earn-view EXAMPLE_HOLD_DAYS): what returns are worked out over, not a choice or a commitment. */
  holdDays: number;
  leverage: number;
  onLeverage: (leverage: number) => void;
  /** The row needs a closer look (thin book, Phoenix only): signing asks for a confirmation. */
  review?: boolean;
  /** Execution-critical data on the page is out of date: signing waits for a refresh. */
  stale?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [liquidationAck, setLiquidationAck] = useState(false);
  const [ackedAt, setAckedAt] = useState(leverage);
  // A new leverage asks for the 3× confirmation again.
  if (ackedAt !== leverage) {
    setAckedAt(leverage);
    setLiquidationAck(false);
  }
  const [reviewAck, setReviewAck] = useState(false);

  const symbol = row.asset.symbol;
  const p = plan(row, { amountUsd, holdDays, leverage });
  const review_ = review ? reviewReasons(row, p.checks) : [];
  // The highest leverage under the market's limit, to offer after a refusal.
  const lower = [...LEVERAGE_OPTIONS].reverse().find((l) => l < leverage && l <= p.marketMax) ?? 1;

  const unavailable = leverage > p.marketMax ? `${limitReason(p.marketMax)} at this size.` : null;

  return (
    <TwoStepDialog
      flow="open"
      params={{ symbol: row.symbol, amountUsd, leverage }}
      displaySymbol={symbol}
      title={<TokenTitle action="Earn" symbol={symbol} image={row.asset.image} />}
      description={OPEN_DESCRIPTION}
      open={open}
      onOpenChange={onOpenChange}
      unavailable={unavailable}
      canSign={!stale && (leverage < MAX_HEDGE_LEVERAGE || liquidationAck) && (review_.length === 0 || reviewAck)}
      signLabel={(step) => OPEN_SIGN_LABEL[step]}
      blockedActions={(kind) =>
        (kind === "leverage" || kind === "leverageChanged") && leverage > 1 ? (
          <Button variant="outline" className="h-11" onClick={() => onLeverage(lower)}>
            Use {formatLeverage(lower)}
          </Button>
        ) : kind === "fundingChanged" || kind === "exitLiquidity" ? (
          <Button variant="outline" className="h-11" onClick={() => onOpenChange(false)}>
            Pick another market
          </Button>
        ) : null
      }
      header={(state) =>
        state.step === "openSpot" && state.phase !== "done" ? (
          <Estimates row={row} p={p} quote={"build" in state && state.build?.step === "openSpot" ? state.build.quote : null} />
        ) : null
      }
      preview={(build) =>
        build.step === "openSpot" ? (
          <OpenSpotPreview row={row} p={p} quote={build.quote}>
            {stale && (
              <p role="alert" className="font-medium text-pretty">
                Prices are out of date. Refresh before you earn.
              </p>
            )}
            <Confirmations
              leverage={build.quote.leverage}
              liquidation={build.quote.liquidation ?? p.liquidation}
              liquidationAck={liquidationAck}
              onLiquidationAck={setLiquidationAck}
              review={review_}
              reviewAck={reviewAck}
              onReviewAck={setReviewAck}
            />
          </OpenSpotPreview>
        ) : build.step === "openShort" ? (
          <OpenShortPreview symbol={symbol} quote={build.quote} />
        ) : build.step === "closeSpot" ? (
          <SellPreview symbol={symbol} quote={build.quote} />
        ) : null
      }
      done={(state) => openDone(state, symbol)}
    />
  );
}
