"use client";

import { useEffect, useState } from "react";

import { Estimates } from "@/components/hedge/hedge-estimates";
import { limitReason, plan, reviewReasons, USDC } from "@/components/hedge/hedge-plan";
import { Confirmations, Preview } from "@/components/hedge/hedge-preview";
import { TransactionDialog } from "@/components/hedge/transaction-dialog";
import { Button } from "@/components/ui/button";
import type { HedgeQuote } from "@/lib/hedge";
import { formatInteger, formatLeverage, MAX_HEDGE_LEVERAGE } from "@/lib/math";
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

/** One-click hedge: size, margin and leverage with estimates → live quote and checks → preview → one wallet signature → send → confirm. */
export function HedgeDialog({
  row,
  amountUsd: initialAmountUsd,
  holdDays,
  leverage: initialLeverage,
  margin: initialMargin,
  review = false,
  stale = false,
  open,
  onOpenChange,
  onSwitchToStandard,
}: {
  row: SpotRow;
  /** The starting hedge size. */
  amountUsd: number;
  /** The example hold (earn-view EXAMPLE_HOLD_DAYS): what returns are worked out over, not a choice or a commitment. */
  holdDays: number;
  leverage: number;
  /** "USDC" or a margin token from row.marginOptions. */
  margin: string;
  /** The row needs a closer look (thin book, Phoenix only): signing asks for a confirmation. */
  review?: boolean;
  /** Execution-critical data on the page is out of date: signing waits for a refresh. */
  stale?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The Efficient hedge was asked for past its max: the dialog moved to USDC margin at this leverage. */
  onSwitchToStandard?: (leverage: number) => void;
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
  const [margin, setMargin] = useState(initialMargin);
  const [leverage, setLeverage] = useState(initialLeverage);
  const [liquidationAck, setLiquidationAck] = useState(false);
  const [reviewAck, setReviewAck] = useState(false);

  const option = margin === USDC ? null : (row.marginOptions.find((o) => o.token === margin) ?? null);
  const amountUsd = typed ?? quotedUsd;
  const p = plan(row, { amountUsd, holdDays, leverage, option });
  const quotedPlan = plan(row, { amountUsd: quotedUsd, holdDays, leverage, option });
  const symbol = row.asset.symbol;
  const aboveEfficientMax = p.efficientMax !== null && leverage > p.efficientMax + 1e-9;
  const aboveMarket = !aboveEfficientMax && quotedPlan.leverage > quotedPlan.marketMax;
  const notBuildable = option !== null && !option.buildable;
  const atZeroTopUp = option !== null && p.usdcOnPhoenixUsd <= 0;
  const review_ = review ? reviewReasons(row, p.checks) : [];

  const chooseLeverage = (next: number) => {
    setLeverage(next);
    setLiquidationAck(false);
  };
  const switchToStandard = () => {
    setMargin(USDC);
    onSwitchToStandard?.(leverage);
  };
  // The highest leverage under the market's limit, to offer after a refusal.
  const lower = [...LEVERAGE_OPTIONS].reverse().find((l) => l < p.leverage && l <= p.marketMax) ?? 1;

  const unavailable =
    typed === null
      ? "Enter a size up to $10,000,000."
      : aboveEfficientMax
        ? "Pick 1× or Max for the Efficient hedge, or switch to the Standard hedge above."
        : aboveMarket
          ? limitReason(quotedPlan.marketMax, symbol)
          : notBuildable
            ? `${option.token} as margin opens after mainnet test. The figures above are estimates.`
            : null;

  const request = { symbol: row.symbol, amountUsd: quotedUsd, margin: option ? option.token : "usdc", leverage: quotedPlan.leverage };

  return (
    <TransactionDialog<HedgeQuote>
      flow={option ? "efficient-open" : "standard-open"}
      title={`Hedge · ${symbol}`}
      description={
        option
          ? `Buy ${option.token} on Jupiter as margin on Phoenix and short ${symbol} together. If any step can't go through, none does.`
          : "Buy on Jupiter and short on Phoenix together, with USDC as margin. If any step can't go through, none does."
      }
      className="sm:max-w-lg"
      open={open}
      onOpenChange={onOpenChange}
      endpoint="/api/hedge"
      body={request}
      checkWith={{ hedge: request }}
      unavailable={unavailable}
      canSign={!stale && (p.leverage < MAX_HEDGE_LEVERAGE || liquidationAck) && (review_.length === 0 || reviewAck)}
      blockedActions={(kind) =>
        (kind === "leverage" || kind === "leverageChanged") && p.leverage > 1 ? (
          <Button variant="outline" className="h-11" onClick={() => chooseLeverage(lower)}>
            Use {formatLeverage(lower)}
          </Button>
        ) : kind === "fundingChanged" || kind === "exitLiquidity" ? (
          <Button variant="outline" className="h-11" onClick={() => onOpenChange(false)}>
            Pick another hedge
          </Button>
        ) : null
      }
      header={(step, build) =>
        step === "done" ? null : (
          <Estimates
            row={row}
            p={p}
            quote={build?.quote ?? null}
            sizeText={sizeText}
            sizeValid={typed !== null}
            onSize={setSizeText}
            onMargin={setMargin}
            requestedLeverage={leverage}
            onLeverage={chooseLeverage}
            aboveEfficientMax={aboveEfficientMax}
            onSwitchToStandard={switchToStandard}
            locked={step === "checking" || step === "signing" || step === "confirming"}
          />
        )
      }
      preview={(build) => (
        <Preview row={row} p={p} build={build}>
          {stale && (
            <p role="alert" className="rounded-lg bg-warning-bg px-3 py-2.5 text-pretty text-warning">
              Prices are out of date. Refresh before hedging.
            </p>
          )}
          <Confirmations
            symbol={symbol}
            p={p}
            liquidation={build.quote.liquidationRise ?? p.liquidation?.rise ?? null}
            atZeroTopUp={atZeroTopUp}
            liquidationAck={liquidationAck}
            onLiquidationAck={setLiquidationAck}
            review={review_}
            reviewAck={reviewAck}
            onReviewAck={setReviewAck}
          />
        </Preview>
      )}
      done={
        option
          ? `Done: you bought ${option.token} as margin on Phoenix and shorted ${symbol}. It's in your Portfolio.`
          : `Done: you bought ${symbol} on Jupiter and shorted it on Phoenix. It's in your Portfolio.`
      }
    />
  );
}
