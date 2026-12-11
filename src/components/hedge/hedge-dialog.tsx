"use client";

import { useEffect, useState } from "react";

import { Estimates } from "@/components/hedge/hedge-estimates";
import { limitReason, plan, reviewReasons } from "@/components/hedge/hedge-plan";
import { Confirmations, OpenShortPreview, OpenSpotPreview, SellPreview } from "@/components/hedge/hedge-preview";
import { TokenTitle, TwoStepDialog } from "@/components/hedge/two-step-dialog";
import { Button } from "@/components/ui/button";
import { formatInteger, formatLeverage, MAX_HEDGE_LEVERAGE } from "@/lib/math";
import type { FlowState, HedgeStep } from "@/lib/hedge-flow";
import type { SpotRow } from "@/lib/scanner-model";
import { LEVERAGE_OPTIONS } from "@/lib/venues";

/** "1,000" → 1000; null unless a positive amount up to $10M. */
export function parseAmountUsd(text: string): number | null {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT_USD ? n : null;
}

const MAX_AMOUNT_USD = 10_000_000;
/** A new size re-quotes once typing pauses this long. */
const REQUOTE_AFTER_MS = 600;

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

/** Earn: size and leverage with estimates → buy on Jupiter (signature 1) → short on Phoenix (signature 2). */
export function HedgeDialog({
  row,
  amountUsd: initialAmountUsd,
  holdDays,
  leverage: initialLeverage,
  review = false,
  stale = false,
  open,
  onOpenChange,
}: {
  row: SpotRow;
  /** The starting size. */
  amountUsd: number;
  /** The example hold (earn-view EXAMPLE_HOLD_DAYS): what returns are worked out over, not a choice or a commitment. */
  holdDays: number;
  leverage: number;
  /** The row needs a closer look (thin book, Phoenix only): signing asks for a confirmation. */
  review?: boolean;
  /** Execution-critical data on the page is out of date: signing waits for a refresh. */
  stale?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [sizeText, setSizeText] = useState(formatInteger(initialAmountUsd));
  const typed = parseAmountUsd(sizeText);
  // The size the quote is for: the typed one once typing pauses.
  const [quotedUsd, setQuotedUsd] = useState(initialAmountUsd);
  useEffect(() => {
    if (typed === null || typed === quotedUsd) return;
    const timer = setTimeout(() => setQuotedUsd(typed), REQUOTE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [typed, quotedUsd]);
  const [leverage, setLeverage] = useState(initialLeverage);
  const [liquidationAck, setLiquidationAck] = useState(false);
  const [reviewAck, setReviewAck] = useState(false);

  const symbol = row.asset.symbol;
  const p = plan(row, { amountUsd: typed ?? quotedUsd, holdDays, leverage });
  const quotedPlan = plan(row, { amountUsd: quotedUsd, holdDays, leverage });
  const review_ = review ? reviewReasons(row, p.checks) : [];
  const chooseLeverage = (next: number) => {
    setLeverage(next);
    setLiquidationAck(false);
  };
  // The highest leverage under the market's limit, to offer after a refusal.
  const lower = [...LEVERAGE_OPTIONS].reverse().find((l) => l < leverage && l <= p.marketMax) ?? 1;

  const unavailable =
    typed === null ? "Enter a size up to $10,000,000." : leverage > quotedPlan.marketMax ? `${limitReason(quotedPlan.marketMax)} at this size.` : null;

  return (
    <TwoStepDialog
      flow="open"
      params={{ symbol: row.symbol, amountUsd: quotedUsd, leverage }}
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
          <Button variant="outline" className="h-11" onClick={() => chooseLeverage(lower)}>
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
          <Estimates
            row={row}
            p={p}
            quote={"build" in state && state.build?.step === "openSpot" ? state.build.quote : null}
            sizeText={sizeText}
            sizeValid={typed !== null}
            onSize={setSizeText}
            onLeverage={chooseLeverage}
            locked={!(state.phase === "quoting" || state.phase === "preview" || state.phase === "blocked" || state.phase === "failed")}
          />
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
