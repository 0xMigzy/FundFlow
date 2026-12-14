"use client";

import { usdc } from "@/components/hedge/hedge-preview";
import { Leg, Row, sol, Sub, TokenTitle, TransactionDialog } from "@/components/hedge/transaction-dialog";
import type { CloseQuote, WithdrawQuote } from "@/lib/hedge-close";
import { formatPercent, formatTokenAmount, formatUsd, sumTokenUnits } from "@/lib/math";
import { DEFAULT_LEVERAGE } from "@/lib/venues";

const TOKEN_DECIMALS_SHOWN = 6;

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
          ? "One transaction: sell on Jupiter for USDC. Simulated again before your wallet opens."
          : "One transaction: buy back the short and withdraw on Phoenix, then sell on Jupiter. Simulated again before your wallet opens."
      }
      open={open}
      onOpenChange={onOpenChange}
      signLabel={sale ? "Sign and sell" : "Sign and close"}
      preview={(build) => (build.flow === "close" ? <ClosePreview symbol={symbol} quote={build.quote} /> : null)}
      done={(build) =>
        build.flow === "close" && build.quote.kind === "spotOnly"
          ? `Done: your ${symbol} is sold for USDC.`
          : `Hedge closed: the short is bought back, its margin withdrawn and your ${symbol} sold for USDC, in one transaction.`
      }
      onRecorded={onRecorded}
    />
  );
}

function ClosePreview({ symbol, quote }: { symbol: string; quote: CloseQuote }) {
  const tokens = formatTokenAmount(sumTokenUnits([quote.tokensInUnits], quote.decimals), TOKEN_DECIMALS_SHOWN);
  const sale = (
    <Leg term="Sell on Jupiter">
      {tokens} {symbol} for ≈ {usdc(quote.usdcOutUnits)} USDC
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
            An earlier hedge left this {symbol} without a short, so there&apos;s nothing to buy back on Phoenix. This sells {tokens} {symbol} for USDC on
            Jupiter.
          </p>
          <dl className="flex flex-col gap-2.5">{sale}</dl>
        </>
      ) : (
        <>
          <dl className="flex flex-col gap-2.5">
            <Leg term="Buy back on Phoenix">
              {quote.baseUnits} {quote.symbol}-PERP{quote.priceLimitUsd !== null && ` at ${formatUsd(quote.priceLimitUsd)} or better`}
              <Sub>Reduce-only: it can only shrink the short, never open a new position.</Sub>
            </Leg>
            <Leg term="Withdraw from Phoenix">
              {usdc(quote.withdrawUnits)} USDC
              <Sub>This hedge&apos;s margin and result at the worst fill allowed; anything above that stays on Phoenix.</Sub>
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
      description="Phoenix's USDC that no open position needs, back to your wallet in one transaction. Simulated before your wallet opens."
      open={open}
      onOpenChange={onOpenChange}
      signLabel="Withdraw"
      preview={(build) => (build.flow === "withdraw" ? <WithdrawPreview quote={build.quote} /> : null)}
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
