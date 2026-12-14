"use client";

import { useState } from "react";

import { limitReason, plan } from "@/components/hedge/hedge-plan";
import { Confirmations, OpenPreview } from "@/components/hedge/hedge-preview";
import { TokenTitle, TransactionDialog } from "@/components/hedge/transaction-dialog";
import { Button } from "@/components/ui/button";
import { formatLeverage, formatTokenAmount, MAX_HEDGE_LEVERAGE, sumTokenUnits } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { LEVERAGE_OPTIONS } from "@/lib/venues";

/** "1,000" → 1000; null unless a positive amount up to $10M. */
export function parseAmountUsd(text: string): number | null {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT_USD ? n : null;
}

const MAX_AMOUNT_USD = 10_000_000;
const TOKEN_DECIMALS_SHOWN = 6;

const OPEN_DESCRIPTION =
  "One transaction: buy on Jupiter, then margin and short on Phoenix. Built with a fresh quote and simulated again before your wallet opens.";

/**
 * Open a hedge: the Earn ticket's amount and leverage → one transaction (Jupiter buy, Phoenix deposit and short), one signature.
 * The ticket holds the choices; a refusal over leverage offers a lower one through `onLeverage`.
 */
export function HedgeDialog({
  row,
  amountUsd,
  holdDays,
  leverage,
  onLeverage,
  stale = false,
  open,
  onOpenChange,
  doneActions,
}: {
  row: SpotRow;
  amountUsd: number;
  /** The example hold (earn-view EXAMPLE_HOLD_DAYS): what returns are worked out over, not a choice or a commitment. */
  holdDays: number;
  leverage: number;
  onLeverage: (leverage: number) => void;
  /** Execution-critical data on the page is out of date: signing waits for a refresh. */
  stale?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Ways on from a finished hedge (Earn: View position). */
  doneActions?: React.ReactNode;
}) {
  const [liquidationAck, setLiquidationAck] = useState(false);
  const [ackedAt, setAckedAt] = useState(leverage);
  // A new leverage asks for the 3× confirmation again.
  if (ackedAt !== leverage) {
    setAckedAt(leverage);
    setLiquidationAck(false);
  }

  const symbol = row.asset.symbol;
  const p = plan(row, { amountUsd, holdDays, leverage });
  // The highest leverage under the market's limit, to offer after a refusal.
  const lower = [...LEVERAGE_OPTIONS].reverse().find((l) => l < leverage && l <= p.marketMax) ?? 1;

  const unavailable = leverage > p.marketMax ? `${limitReason(p.marketMax)} at this size.` : null;

  return (
    <TransactionDialog
      flow="open"
      params={{ symbol: row.symbol, amountUsd, leverage }}
      title={<TokenTitle action="Open hedge" symbol={symbol} image={row.asset.image} />}
      description={OPEN_DESCRIPTION}
      open={open}
      onOpenChange={onOpenChange}
      unavailable={unavailable}
      canSign={!stale && (leverage < MAX_HEDGE_LEVERAGE || liquidationAck)}
      signLabel="Sign and open"
      blockedActions={(kind) =>
        (kind === "leverage" || kind === "leverageChanged") && leverage > 1 ? (
          <Button variant="outline" className="h-11" onClick={() => onLeverage(lower)}>
            Use {formatLeverage(lower)}
          </Button>
        ) : kind === "fundingChanged" || kind === "exitLiquidity" || kind === "mismatch" ? (
          <Button variant="outline" className="h-11" onClick={() => onOpenChange(false)}>
            Pick another market
          </Button>
        ) : null
      }
      preview={(build) =>
        build.flow === "open" ? (
          <OpenPreview row={row} p={p} quote={build.quote}>
            {stale && (
              <p role="alert" className="font-medium text-pretty">
                Prices are out of date. Refresh before you open the hedge.
              </p>
            )}
            <Confirmations
              leverage={build.quote.leverage}
              liquidation={build.quote.liquidation ?? p.liquidation}
              liquidationAck={liquidationAck}
              onLiquidationAck={setLiquidationAck}
            />
          </OpenPreview>
        ) : null
      }
      done={(build) =>
        build.flow === "open"
          ? `Hedge open: you hold ≈${formatTokenAmount(sumTokenUnits([build.quote.tokensOutUnits], build.quote.decimals), TOKEN_DECIMALS_SHOWN)} ${symbol} and a ${build.quote.baseUnits} ${build.quote.symbol} short on Phoenix, opened in one transaction.`
          : null
      }
      doneActions={doneActions}
    />
  );
}
