"use client";

import { useId } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { PenLine, TrendingDown, TrendingUp } from "lucide-react";

import { ticketFees } from "@/components/earn/figures";
import { InfoTip } from "@/components/earn/opportunity-parts";
import { parseCollateral, parseQuote, useDebounced, useJson } from "@/components/earn/use-json";
import { EarnButton, ONE_CLICK_READY } from "@/components/hedge/earn-button";
import { LeverageChoice } from "@/components/hedge/hedge-choices";
import { plan } from "@/components/hedge/hedge-plan";
import type { Activation } from "@/components/hedge/use-phoenix-activation";
import { RemoteLogo } from "@/components/remote-logo";
import { TradeLink } from "@/components/scanner/parts";
import { useWalletBalances } from "@/components/wallet/use-wallet-balances";
import { EXAMPLE_HOLD_DAYS } from "@/lib/earn-view";
import { formatPercent, formatTokenAmount, formatUsd, formatUsdFine, sumTokenUnits } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

/** A new amount re-quotes the swap once typing pauses this long. */
const REQUOTE_AFTER_MS = 600;
const TOKEN_DECIMALS_SHOWN = 6;

/** The Earn ticket: amount and leverage, what each leg does, the costs and the wallet, then the one main button. */
export function Ticket({
  row,
  amountText,
  amountUsd,
  onAmount,
  leverage,
  onLeverage,
  activation,
  onEarn,
}: {
  row: SpotRow;
  amountText: string;
  /** The parsed amount; null while the text isn't a valid amount. */
  amountUsd: number | null;
  onAmount: (text: string) => void;
  leverage: number;
  onLeverage: (leverage: number) => void;
  activation: Activation;
  onEarn: () => void;
}) {
  const ids = useId();
  const symbol = row.asset.symbol;
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const balances = useWalletBalances(publicKey);
  const collateral = useJson(wallet ? `/api/phoenix/collateral?wallet=${wallet}` : null, parseCollateral);
  const quotedUsd = useDebounced(amountUsd, REQUOTE_AFTER_MS);
  const quote = useJson(quotedUsd === null ? null : `/api/quote?symbol=${encodeURIComponent(row.symbol)}&amountUsd=${quotedUsd}`, parseQuote);
  // A quote counts only for the amount on screen.
  const q = quote.status === "ready" && quotedUsd === amountUsd ? quote.data : null;

  const size = amountUsd ?? 0;
  const p = plan(row, { amountUsd: size, holdDays: EXAMPLE_HOLD_DAYS, leverage });
  const idleMarginUsd = collateral.status === "ready" ? collateral.data.idleMarginUsd : null;
  const fees = ticketFees(row, size, leverage, q?.priceImpactPct ?? null, idleMarginUsd);
  const tokens = q ? formatTokenAmount(sumTokenUnits([q.tokensOut], q.decimals), TOKEN_DECIMALS_SHOWN) : null;
  const pending = amountUsd !== null && q === null && quote.status !== "error";

  return (
    <section aria-labelledby={`${ids}-title`} className="flex flex-col gap-4 rounded-lg border bg-card p-5 max-sm:p-4 lg:sticky lg:top-24">
      <div className="flex items-center justify-between gap-3">
        <h2 id={`${ids}-title`} className="text-lg font-semibold">
          Earn
        </h2>
        <span className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-sm font-medium">
          <RemoteLogo src={row.asset.image} size={16} />
          {symbol}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-amount`} className="text-[13px] text-muted-foreground">
          Amount
        </label>
        <div className="relative">
          <input
            id={`${ids}-amount`}
            inputMode="decimal"
            value={amountText}
            onChange={(e) => onAmount(e.target.value)}
            aria-invalid={amountUsd === null}
            aria-describedby={amountUsd === null ? `${ids}-amount-error` : undefined}
            className="h-12 w-full rounded-md border border-input bg-background pr-16 pl-3 text-xl tabular-nums outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive"
          />
          <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">
            USDC
          </span>
        </div>
        {amountUsd === null && (
          <p id={`${ids}-amount-error`} className="text-[13px] text-destructive">
            Enter an amount up to $10,000,000.
          </p>
        )}
      </div>

      <LeverageChoice value={leverage} marketMax={p.marketMax} onChange={onLeverage} liquidation={p.liquidation} />

      <dl className="flex flex-col gap-1.5 text-sm" aria-busy={pending}>
        <div className="flex items-center justify-between gap-3">
          <dt className="inline-flex items-center gap-1.5 text-positive">
            <TrendingUp aria-hidden="true" className="size-4" />
            Buy spot
          </dt>
          <dd className="font-medium tabular-nums">{tokens ? `${tokens} ${symbol}` : "—"}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="inline-flex items-center gap-1.5 text-destructive">
            <TrendingDown aria-hidden="true" className="size-4" />
            Short perp
          </dt>
          <dd className="font-medium tabular-nums">{tokens ? `${tokens} ${symbol}` : "—"}</dd>
        </div>
      </dl>

      <dl className="flex flex-col divide-y rounded-md border text-[13px]">
        <FeeRow label="Phoenix taker fee" tip="Phoenix's taker fee to open and later close the short, with its spread.">
          {formatUsdFine(fees.perpFeesUsd)}
        </FeeRow>
        <FeeRow label="Swap price impact" tip="How far your buy moves the price on Jupiter, from a live quote at this amount.">
          {q?.priceImpactPct == null ? "—" : formatPercent(q.priceImpactPct, { decimals: 2 })}
        </FeeRow>
        <FeeRow label="Est. entry cost" tip="Getting in: half of Phoenix's round trip plus the swap's price impact. Network fees come on top.">
          {fees.entryCostUsd === null ? "—" : formatUsdFine(fees.entryCostUsd)}
        </FeeRow>
        <FeeRow label="Est. short margin" tip="USDC held on Phoenix as margin for the short: the amount divided by the leverage.">
          {formatUsd(fees.marginUsd)}
        </FeeRow>
        <FeeRow label="Liquidation distance" tip="How far the price must rise before Phoenix liquidates the short, from its mark price.">
          {p.liquidation ? formatPercent(p.liquidation.rise, { decimals: 0 }) : "—"}
        </FeeRow>
      </dl>

      <div className="flex flex-col gap-1.5 border-t pt-4 text-sm">
        <WalletRow label="Wallet USDC needed">{amountUsd === null ? "—" : formatUsd(fees.walletNeededUsd)}</WalletRow>
        <WalletRow label="Wallet USDC available">{balances.status === "ready" ? formatUsd(balances.usdc) : "—"}</WalletRow>
        <WalletRow label="Free Phoenix collateral">
          {idleMarginUsd === null ? "—" : formatUsd(idleMarginUsd)}
        </WalletRow>
        <p className="mt-1 text-[13px] text-muted-foreground">
          Your wallet&apos;s USDC buys the spot. The short&apos;s margin comes from free Phoenix collateral first, then your wallet.
        </p>
      </div>

      <div role="note" className="flex gap-3 rounded-md border p-3">
        <PenLine aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="text-[13px]">
          <p className="font-medium">Two signatures</p>
          <p className="text-muted-foreground">Buy on Jupiter, then short on Phoenix. Checked with CoinGecko data before you sign.</p>
        </div>
      </div>

      {ONE_CLICK_READY ? (
        <EarnButton symbol={symbol} activation={activation} onEarn={onEarn} disabled={amountUsd === null} />
      ) : (
        <TradeLink href={row.marketUrl} srText={`short ${symbol} on Phoenix`}>
          Trade on Phoenix
        </TradeLink>
      )}
    </section>
  );
}

function FeeRow({ label, tip, children }: { label: string; tip: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-3 px-3">
      <dt className="inline-flex items-center gap-1.5">
        {label}
        <InfoTip label={`About ${label.toLowerCase()}`}>{tip}</InfoTip>
      </dt>
      <dd className="font-medium tabular-nums">{children}</dd>
    </div>
  );
}

function WalletRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium tabular-nums">{children}</span>
    </div>
  );
}

/** The ticket's box while Earn loads, the same height as the loaded ticket. */
export function TicketSkeleton() {
  return <div aria-hidden="true" className="h-[760px] rounded-lg border bg-card" />;
}
