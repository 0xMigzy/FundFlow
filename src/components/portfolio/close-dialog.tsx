"use client";

import { Leg, Row, Sub, TransactionDialog } from "@/components/hedge/transaction-dialog";
import type { CloseQuote } from "@/lib/hedge-close";
import type { Built } from "@/lib/hedge-flow";
import { formatTokenAmount, formatUnits, formatUsd, sumTokenUnits } from "@/lib/math";

const USDC_DECIMALS = 6;
const SOL_DECIMALS = 9;
const TOKEN_DECIMALS_SHOWN = 6;

/** Unwinds both legs of a hedge in one transaction, with the same checks as opening it. */
export function CloseDialog({
  symbol,
  open,
  onOpenChange,
  onClosed,
}: {
  symbol: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed: () => void;
}) {
  return (
    <TransactionDialog<CloseQuote>
      title={`Close the ${symbol} hedge in one transaction`}
      description="Buy the short back on Phoenix, withdraw the margin and sell any spot FundFlow bought, together. Tokens you already held come back to your wallet. If any part can't go through, nothing does."
      open={open}
      onOpenChange={onOpenChange}
      endpoint="/api/hedge/close"
      body={{ symbol }}
      preview={(build) => <ClosePreview symbol={symbol} build={build} />}
      done="Done: both legs are closed and the USDC is back in your wallet."
      onRecorded={onClosed}
    />
  );
}

function ClosePreview({ symbol, build }: { symbol: string; build: Built<CloseQuote> }) {
  const { quote } = build;
  const efficient = quote.margin !== "usdc";
  const held = quote.origin === "held";
  const spotToken = efficient ? quote.margin : symbol;
  const spot = `${formatTokenAmount(sumTokenUnits([quote.spot.unitsIn], quote.spot.decimals), TOKEN_DECIMALS_SHOWN)} ${spotToken}`;
  const out = BigInt(quote.spot.usdcOut);
  const minOut = BigInt(quote.spot.minUsdcOut);
  const withdraw = BigInt(quote.withdrawUnits);
  const usd = (units: bigint) => formatUsd(sumTokenUnits([units.toString()], USDC_DECIMALS));
  const sell = (
    <Leg term="Sell on Jupiter">
      {spot} for ≈ {usd(out)} USDC
      <Sub>At least {usd(minOut)}, or nothing happens.</Sub>
    </Leg>
  );

  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5 rounded-lg border p-3">
        {!efficient && !held && sell}
        <Leg term="Buy back on Phoenix">
          {quote.short.baseUnits} {symbol} at ≈ {formatUsd(quote.short.markPriceUsd)}
          <Sub>
            Reduce-only, so it can&apos;t open a new position. Fills completely at {formatUsd(quote.short.priceLimitUsd)} or
            better, or nothing happens.
          </Sub>
        </Leg>
        <Leg term="Withdraw from Phoenix">
          {efficient ? `${spot} and ${usd(withdraw)} USDC` : `${usd(withdraw)} USDC`}
          <Sub>
            {efficient
              ? `The ${spotToken} that backed the short, and the USDC top-up and result at the worst fill allowed; anything above that stays on Phoenix.`
              : "The hedge's margin and result at the worst fill allowed; anything above that stays on Phoenix."}
          </Sub>
        </Leg>
        {efficient && !held && sell}
        {held && (
          <Leg term="Stays yours">
            {spot}
            <Sub>{efficient ? "Back in your wallet; nothing is sold." : "Your shares never left your wallet; nothing is sold."}</Sub>
          </Leg>
        )}
      </dl>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="You receive">
          {held ? `${efficient ? `${spot} and ` : ""}≈ ${usd(withdraw)} USDC` : `≈ ${usd(out + withdraw)} USDC (at least ${usd(minOut + withdraw)})`}
        </Row>
        <Row term="Phoenix withdrawal fee on close">
          {formatUsd(quote.withdrawalFeeUsd)}
          <Sub>not charged (FundFlow uses Phoenix&apos;s fee-free withdrawal)</Sub>
        </Row>
        <Row term="Network fee">{formatUnits(BigInt(quote.networkFeeLamports), SOL_DECIMALS)} SOL</Row>
      </dl>
    </div>
  );
}
