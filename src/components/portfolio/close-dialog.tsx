"use client";

import { usdc } from "@/components/hedge/hedge-preview";
import { Leg, Row, sol, Sub, TokenTitle, TransactionDialog } from "@/components/hedge/transaction-dialog";
import type { CloseQuote, WithdrawQuote } from "@/lib/hedge-close";
import { formatPercent, formatTokenUsd, formatUsd, sumTokenUnits, valueUsd } from "@/lib/math";
import { DEFAULT_LEVERAGE } from "@/lib/venues";

/**
 * Closes the hedges on `symbol` in one transaction: the short bought back and
 * its margin withdrawn on Phoenix, and the coin sold on Jupiter. For a coin an
 * earlier two-signature hedge left without a short, the same transaction is the
 * sale alone.
 */
export function CloseDialog({
  symbol,
  sale = false,
  open,
  onOpenChange,
  onRecorded,
}: {
  symbol: string;
  /** Opened from a "Not hedged" row: the coin alone is sold. */
  sale?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRecorded: () => void;
}) {
  return (
    <TransactionDialog
      flow="close"
      params={{ symbol, amountUsd: 0, leverage: DEFAULT_LEVERAGE }}
      title={<TokenTitle action={sale ? "Sell" : "Close"} symbol={symbol} />}
      description={
        sale
          ? "Sells your coin for USDC on Jupiter in one transaction. FundFlow tests it before your wallet opens."
          : "Buys back the short and withdraws your margin from Phoenix, then sells the coin on Jupiter. It's one transaction, tested before your wallet opens."
      }
      open={open}
      onOpenChange={onOpenChange}
      signLabel={sale ? "Sign and sell" : "Sign and close"}
      preview={(build) => (build.flow === "close" ? <ClosePreview symbol={symbol} quote={build.quote} /> : null)}
      done={(build) =>
        build.flow === "close" && build.quote.kind === "spotOnly"
          ? `${symbol} sold for USDC`
          : `Hedge closed. Your ${symbol} is sold and the margin is back in your wallet as USDC.`
      }
      onRecorded={onRecorded}
    />
  );
}

function ClosePreview({ symbol, quote }: { symbol: string; quote: CloseQuote }) {
  // The coins' dollar value is the USDC the sale returns, stated beside them.
  const tokens = formatTokenUsd(sumTokenUnits([quote.tokensInUnits], quote.decimals), symbol, null);
  const shortSize = Number(quote.baseUnits);
  const sale = (
    <Leg term="Sell on Jupiter">
      {tokens} for ≈ {usdc(quote.usdcOutUnits)} USDC
      <Sub>
        At least {usdc(quote.minUsdcOutUnits)}, or the whole transaction fails. {quote.route === "direct" ? "Straight to USDC." : "Through more than one pool."}
      </Sub>
    </Leg>
  );
  return (
    <div className="flex flex-col gap-3">
      {quote.kind === "spotOnly" ? (
        <>
          <p className="text-pretty">
            An earlier hedge left this {symbol} without a short, so there&apos;s nothing to buy back on Phoenix. This sells {tokens} for ≈{" "}
            {usdc(quote.usdcOutUnits)} USDC on Jupiter.
          </p>
          <dl className="flex flex-col gap-2.5">{sale}</dl>
        </>
      ) : (
        <>
          <dl className="flex flex-col gap-2.5">
            <Leg term="Buy back on Phoenix">
              {formatTokenUsd(shortSize, `${quote.symbol}-PERP`, quote.markPriceUsd === null ? null : valueUsd(shortSize, quote.markPriceUsd))}
              {quote.priceLimitUsd !== null && ` at ${formatUsd(quote.priceLimitUsd)} or better`}
              <Sub>Reduce-only: it can&apos;t open a new position.</Sub>
            </Leg>
            <Leg term="Withdraw from Phoenix">
              {usdc(quote.withdrawUnits)} USDC
              <Sub>Your margin plus the short&apos;s result, if it fills at the worst allowed price. Anything extra stays on Phoenix.</Sub>
            </Leg>
            {sale}
          </dl>
          <p className="text-[13px] text-muted-foreground">
            The coins sold match the short within {formatPercent(Math.abs(quote.mismatch), { decimals: 2 })}.
          </p>
        </>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="Network fee">{sol(quote.networkFeeLamports)}</Row>
      </dl>
    </div>
  );
}

/** One signature: Phoenix's USDC that no open position needs, back to the wallet. */
export function WithdrawDialog({ open, onOpenChange, onRecorded }: { open: boolean; onOpenChange: (open: boolean) => void; onRecorded: () => void }) {
  return (
    <TransactionDialog
      flow="withdraw"
      params={{ symbol: "USDC", amountUsd: 0, leverage: DEFAULT_LEVERAGE }}
      title="Withdraw"
      description="Moves unused USDC from Phoenix to your wallet in one transaction. FundFlow tests it before your wallet opens."
      open={open}
      onOpenChange={onOpenChange}
      signLabel="Withdraw"
      preview={(build) => (build.flow === "withdraw" ? <WithdrawPreview quote={build.quote} /> : null)}
      done={() => "USDC is back in your wallet"}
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
