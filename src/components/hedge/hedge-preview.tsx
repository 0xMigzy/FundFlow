"use client";

import { Check } from "lucide-react";

import type { Plan } from "@/components/hedge/hedge-plan";
import { Leg, Row, Sub } from "@/components/hedge/transaction-dialog";
import { MAX_MARGIN_PEG_GAP } from "@/lib/efficient-option";
import type { HedgeQuote } from "@/lib/hedge";
import type { Built } from "@/lib/hedge-flow";
import { failedChecks, hedgeChecks, NO_CHECK_INPUTS } from "@/lib/hedge-checks";
import {
  formatLeverage,
  formatPercent,
  formatTokenAmount,
  formatUnits,
  formatUsd,
  formatUsdFine,
  MAX_HEDGE_LEVERAGE,
  standardCapitalUsd,
  sumTokenUnits,
  unhedgedUnits,
  valueUsd,
} from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

const USDC_DECIMALS = 6;
const SOL_DECIMALS = 9;
const TOKEN_DECIMALS_SHOWN = 6;
/** From this leverage the liquidation warning shows before signing; at MAX_HEDGE_LEVERAGE it must be ticked. */
const WARN_FROM_LEVERAGE = 3;

/** What must be read (and at 5× or on a review row, ticked) before the wallet opens. */
export function Confirmations({
  symbol,
  p,
  liquidation,
  atZeroTopUp,
  liquidationAck,
  onLiquidationAck,
  review,
  reviewAck,
  onReviewAck,
}: {
  symbol: string;
  p: Plan;
  liquidation: number | null;
  atZeroTopUp: boolean;
  liquidationAck: boolean;
  onLiquidationAck: (v: boolean) => void;
  review: string[];
  reviewAck: boolean;
  onReviewAck: (v: boolean) => void;
}) {
  const leveraged = p.leverage >= WARN_FROM_LEVERAGE;
  if (!leveraged && !atZeroTopUp && review.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {leveraged && (
        <div role="note" className="flex flex-col gap-2 rounded-lg bg-warning-bg px-3 py-2.5 text-pretty text-warning">
          <p>
            At {formatLeverage(p.leverage)}, the short is liquidated if {symbol} rises about{" "}
            {liquidation === null ? "a little" : formatPercent(liquidation, { decimals: 0 })}. Your spot gain sits in your wallet, not on Phoenix, so you
            can lose the hedge even though you&apos;re hedged.
          </p>
          {p.leverage >= MAX_HEDGE_LEVERAGE && (
            <Tick checked={liquidationAck} onChange={onLiquidationAck}>
              I understand the liquidation risk
            </Tick>
          )}
        </div>
      )}
      {atZeroTopUp && p.option && (
        <p role="note" className="rounded-lg bg-warning-bg px-3 py-2.5 text-pretty text-warning">
          If {p.option.token}&apos;s price feed stalls, the short can be liquidated.
        </p>
      )}
      {review.length > 0 && (
        <div role="note" className="flex flex-col gap-2 rounded-lg bg-warning-bg px-3 py-2.5 text-pretty text-warning">
          <b className="font-semibold">This hedge needs a closer look.</b>
          <ul className="list-disc pl-5">
            {review.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <Tick checked={reviewAck} onChange={onReviewAck}>
            I&apos;ve read why this hedge needs a closer look
          </Tick>
        </div>
      )}
    </div>
  );
}

function Tick({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2.5 font-medium text-foreground">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-5 accent-primary" />
      {children}
    </label>
  );
}

/** What the live quote fixes: exact amounts, the short's lots, margin, liquidation, the network fee, and warnings against the live mark. */
export function Preview({ row, p, build, children }: { row: SpotRow; p: Plan; build: Built<HedgeQuote>; children: React.ReactNode }) {
  const { quote } = build;
  const { amountUsd } = quote;
  const symbol = row.asset.symbol;
  const eff = quote.efficient;
  const bought = eff ? eff.margin : symbol;
  const tokens = sumTokenUnits([quote.spot.tokensOut], quote.spot.decimals);
  const minTokens = sumTokenUnits([quote.spot.minTokensOut], quote.spot.decimals);
  const shortUnits = Number(quote.short.baseUnits);
  const shortUsd = valueUsd(shortUnits, quote.short.markPriceUsd);
  // Phoenix trades in whole lots: what the rounded short leaves of the spot (in the coin, for a margin token).
  const left = unhedgedUnits(eff ? tokens * eff.exchangeRate : tokens, shortUnits);
  // The CoinGecko checks for this amount, against the live Phoenix mark.
  const checks = hedgeChecks({
    ...(row.checkInputs ?? NO_CHECK_INPUTS),
    ...(p.option ? { liquidityUsd: p.option.exitLiquidityUsd, rwaUsd: null } : {}),
    marginPeg: p.option?.peg ? { symbol: p.option.token, limit: MAX_MARGIN_PEG_GAP, ...p.option.peg } : null,
    markUsd: quote.short.markPriceUsd,
    apr: row.apr,
    hourlyRate: row.hourlyRate,
    amountUsd,
    tokenised: !eff && row.asset.kind === "rwa",
  });
  const warnings = failedChecks(checks).map((f) => f.reason);

  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5 rounded-lg border p-3">
        <Leg term="Buy on Jupiter">
          ≈ {formatTokenAmount(tokens, TOKEN_DECIMALS_SHOWN)} {bought} for {formatUsd(amountUsd)} USDC
          <Sub>
            At least {formatTokenAmount(minTokens, TOKEN_DECIMALS_SHOWN)} {bought}, or nothing happens.
          </Sub>
        </Leg>
        <Leg term="Short on Phoenix">
          {quote.short.baseUnits} {symbol} ≈ {formatUsd(shortUsd)} at {formatUsd(quote.short.markPriceUsd)}
          <Sub>
            Rounded to Phoenix&apos;s {quote.short.lotSize} {symbol} lots. Fills completely at {formatUsd(quote.short.priceLimitUsd)} or better, or nothing
            happens.
          </Sub>
        </Leg>
        <Leg term={left >= 0 ? "Left unhedged" : "Shorted beyond the spot"}>
          ≈ {formatTokenAmount(Math.abs(left), TOKEN_DECIMALS_SHOWN)} {symbol} ≈ {formatUsdFine(valueUsd(Math.abs(left), quote.short.markPriceUsd))}
          <Sub>The spot minus the rounded short; its price moves aren&apos;t hedged.</Sub>
        </Leg>
        <Leg term="Margin on Phoenix">
          {eff
            ? `${formatUnits(BigInt(eff.marginUnits), eff.marginDecimals)} ${eff.margin} + ${formatUnits(BigInt(eff.topUpUsdcUnits), USDC_DECIMALS)} USDC top-up`
            : `${formatUsd(standardCapitalUsd(amountUsd, quote.leverage) - amountUsd)} USDC deposited for the short`}
          <Sub>
            {formatLeverage(quote.leverage)} leverage. Liquidation at{" "}
            {quote.liquidationPriceUsd === null || quote.liquidationRise === null
              ? "an unknown price"
              : `${formatUsd(quote.liquidationPriceUsd)}, ${formatPercent(quote.liquidationRise, { decimals: 0 })} price rise away`}
            .
          </Sub>
        </Leg>
      </dl>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="You spend">
          {formatUnits(BigInt(quote.usdcUnits), USDC_DECIMALS)} USDC + {formatUnits(BigInt(quote.networkFeeLamports), SOL_DECIMALS)} SOL network fee
        </Row>
      </dl>

      {warnings.length > 0 && (
        <div role="note" className="rounded-lg bg-warning-bg px-3 py-2.5 text-pretty text-warning">
          <b className="font-semibold">Check before you sign.</b>
          <ul className="mt-1 list-disc pl-5">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {row.flags.includes("marketClosed") && (
        <p role="note" className="rounded-lg bg-warning-bg px-3 py-2.5 text-pretty text-warning">
          <b className="font-semibold">US market closed.</b> {symbol}&apos;s price can jump when trading opens, and the token and the perp can drift apart until then.
        </p>
      )}

      {children}

      <ul className="flex flex-col gap-1 text-[13px] text-muted-foreground">
        <li className="flex items-center gap-1.5">
          <Check aria-hidden="true" className="size-3.5 text-positive" strokeWidth={2.5} />
          Simulated before your wallet opens
        </li>
        <li className="flex items-center gap-1.5">
          <Check aria-hidden="true" className="size-3.5 text-positive" strokeWidth={2.5} />
          Sign once in your wallet
        </li>
      </ul>
    </div>
  );
}
