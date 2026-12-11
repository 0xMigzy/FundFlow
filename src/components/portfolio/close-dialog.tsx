"use client";

import { useState } from "react";

import { LeverageChoice } from "@/components/hedge/hedge-choices";
import { OPEN_DESCRIPTION, openDone } from "@/components/hedge/hedge-dialog";
import { Confirmations, OpenShortPreview, SellPreview } from "@/components/hedge/hedge-preview";
import { Leg, Row, Sub, TokenTitle, TwoStepDialog } from "@/components/hedge/two-step-dialog";
import type { CloseShortQuote, WithdrawQuote } from "@/lib/hedge-close";
import type { HedgeStep } from "@/lib/hedge-flow";
import { formatUnits, formatUsd, MAX_HEDGE_LEVERAGE, sumTokenUnits } from "@/lib/math";
import { DEFAULT_LEVERAGE } from "@/lib/venues";

const USDC_DECIMALS = 6;
const SOL_DECIMALS = 9;

const usdc = (units: string) => formatUsd(sumTokenUnits([units], USDC_DECIMALS));
const sol = (lamports: number) => `${formatUnits(BigInt(lamports), SOL_DECIMALS)} SOL`;

/**
 * Closes a hedge in two signatures: the short on Phoenix (reduce-only, with
 * its margin withdrawn), then the token on Jupiter. `start` "closeSpot" opens
 * it at the sale (the short is already closed).
 */
export function CloseDialog({
  symbol,
  held,
  start = "closeShort",
  sellLabel = "Retry sell",
  open,
  onOpenChange,
  onRecorded,
  onKept,
}: {
  symbol: string;
  /** "0.52 SOL": what the wallet holds, for the recovery's words. */
  held: string;
  start?: "closeShort" | "closeSpot";
  /** The sale's button when the dialog opens at it. */
  sellLabel?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRecorded: () => void;
  onKept: () => void;
}) {
  return (
    <TwoStepDialog
      flow="close"
      start={{ step: start }}
      params={{ symbol, amountUsd: 0, leverage: DEFAULT_LEVERAGE }}
      title={<TokenTitle action="Close" symbol={symbol} />}
      description="Two quick signatures: close the short on Phoenix, then sell on Jupiter. FundFlow checks both before you sign."
      open={open}
      onOpenChange={onOpenChange}
      signLabel={(step) => (step === "closeShort" ? "Close" : sellLabel)}
      held={held}
      preview={(build) =>
        build.step === "closeShort" ? <CloseShortPreview symbol={symbol} quote={build.quote} /> : build.step === "closeSpot" ? <SellPreview symbol={symbol} quote={build.quote} /> : null
      }
      done={() => `Done: the short is closed and your ${symbol} is sold for USDC.`}
      onRecorded={onRecorded}
      onKept={onKept}
    />
  );
}

function CloseShortPreview({ symbol, quote }: { symbol: string; quote: CloseShortQuote }) {
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5">
        <Leg term="Step 1: close the short on Phoenix">
          Buy back {quote.baseUnits} {symbol} at ≈ {formatUsd(quote.markPriceUsd)}
          <Sub>
            Reduce-only, so it can&apos;t open a new position. Fills completely at {formatUsd(quote.priceLimitUsd)} or better, or nothing happens.
            Then {usdc(quote.withdrawUnits)} USDC of margin and result comes back to your wallet, at the worst fill allowed; anything above that stays
            on Phoenix.
          </Sub>
        </Leg>
        <Leg term="Step 2: sell on Jupiter">
          The {symbol} in your wallet, for USDC
          <Sub>Quoted fresh once step 1 lands.</Sub>
        </Leg>
      </dl>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="Network fee, step 1">{sol(quote.networkFeeLamports)}</Row>
      </dl>
    </div>
  );
}

/** The short or the sale still to do after a buy: opened from Portfolio's unhedged row. */
export function RetryOpenDialog({
  symbol,
  held,
  start,
  open,
  onOpenChange,
  onRecorded,
}: {
  symbol: string;
  held: string;
  start: Extract<HedgeStep, "openShort" | "closeSpot">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRecorded: () => void;
}) {
  const [leverage, setLeverage] = useState(DEFAULT_LEVERAGE);
  const [ack, setAck] = useState(false);
  return (
    <TwoStepDialog
      flow="open"
      start={{ step: start }}
      params={{ symbol, amountUsd: 0, leverage }}
      title={<TokenTitle action="Earn" symbol={symbol} />}
      description={OPEN_DESCRIPTION}
      open={open}
      onOpenChange={onOpenChange}
      held={held}
      canSign={leverage < MAX_HEDGE_LEVERAGE || ack}
      signLabel={(step) => (step === "openShort" ? "Retry short" : "Sell back to USDC")}
      header={(state) =>
        state.step === "openShort" && (state.phase === "quoting" || state.phase === "preview" || state.phase === "blocked") ? (
          <LeverageChoice
            value={leverage}
            marketMax={null}
            onChange={(next) => {
              setLeverage(next);
              setAck(false);
            }}
            liquidation={state.phase === "preview" && state.build.step === "openShort" && state.build.quote.leverage === leverage ? state.build.quote.liquidation : null}
          />
        ) : null
      }
      preview={(build) =>
        build.step === "openShort" ? (
          <OpenShortPreview symbol={symbol} quote={build.quote}>
            <Confirmations
              leverage={build.quote.leverage}
              liquidation={build.quote.liquidation}
              liquidationAck={ack}
              onLiquidationAck={setAck}
              review={[]}
              reviewAck
              onReviewAck={() => undefined}
            />
          </OpenShortPreview>
        ) : build.step === "closeSpot" ? (
          <SellPreview symbol={symbol} quote={build.quote} />
        ) : null
      }
      done={(state) => openDone(state, symbol)}
      onRecorded={onRecorded}
    />
  );
}

/** One signature: Phoenix's USDC that no open position needs, back to the wallet, fee-free. */
export function WithdrawDialog({ open, onOpenChange, onRecorded }: { open: boolean; onOpenChange: (open: boolean) => void; onRecorded: () => void }) {
  return (
    <TwoStepDialog
      flow="withdraw"
      params={{ symbol: "USDC", amountUsd: 0, leverage: DEFAULT_LEVERAGE }}
      title="Withdraw"
      description="Phoenix's USDC that no open position needs, back to your wallet in one signature. Simulated before your wallet opens."
      open={open}
      onOpenChange={onOpenChange}
      signLabel={() => "Withdraw"}
      preview={(build) => (build.step === "withdraw" ? <WithdrawPreview quote={build.quote} /> : null)}
      done={() => "Done: the USDC is back in your wallet."}
      onRecorded={onRecorded}
    />
  );
}

function WithdrawPreview({ quote }: { quote: WithdrawQuote }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
      <Row term="Withdraw from Phoenix">{usdc(quote.withdrawUnits)} USDC</Row>
      <Row term="Network fee">{sol(quote.networkFeeLamports)}</Row>
    </dl>
  );
}
