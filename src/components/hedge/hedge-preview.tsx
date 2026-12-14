"use client";

import type { Plan } from "@/components/hedge/hedge-plan";
import { leverageTone } from "@/components/hedge/hedge-choices";
import { Leg, Row, sol, Sub } from "@/components/hedge/transaction-dialog";
import { failedChecks, hedgeChecks, NO_CHECK_INPUTS } from "@/lib/hedge-checks";
import type { Liquidation, OpenQuote } from "@/lib/hedge";
import { formatLeverage, formatPercent, formatTokenUsd, formatUsd, MAX_HEDGE_LEVERAGE, sumTokenUnits, tokenPriceUsd, valueUsd } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

export const USDC_DECIMALS = 6;

export const usdc = (units: string) => formatUsd(sumTokenUnits([units], USDC_DECIMALS));

/** At 3×: the liquidation warning, ticked before the wallet opens. */
export function Confirmations({
  leverage,
  liquidation,
  liquidationAck,
  onLiquidationAck,
}: {
  leverage: number;
  liquidation: Liquidation;
  liquidationAck: boolean;
  onLiquidationAck: (v: boolean) => void;
}) {
  if (leverage < MAX_HEDGE_LEVERAGE) return null;
  return (
    <div role="note" className="flex flex-col gap-2 text-pretty">
      <p className="text-destructive">
        At {formatLeverage(leverage)}, a price rise of {liquidation === null ? "a few percent" : `about ${formatPercent(liquidation.rise, { decimals: 0 })}`} liquidates
        your short. Watch it in Portfolio.
      </p>
      <label className="flex min-h-11 cursor-pointer items-center gap-2.5 font-medium text-foreground">
        <input type="checkbox" checked={liquidationAck} onChange={(e) => onLiquidationAck(e.target.checked)} className="size-5 accent-primary" />
        I understand the liquidation risk
      </label>
    </div>
  );
}

/**
 * The open's live build: one transaction with three parts (the Jupiter buy, the
 * Phoenix margin, the Phoenix short), how closely the spot covers the short, and
 * warnings against the live mark.
 */
export function OpenPreview({
  row,
  p,
  quote,
  children,
}: {
  row: SpotRow;
  p: Plan;
  quote: OpenQuote;
  children: React.ReactNode;
}) {
  const symbol = row.asset.symbol;
  const tokens = sumTokenUnits([quote.tokensOutUnits], quote.decimals);
  const spentUsd = sumTokenUnits([quote.usdcInUnits], USDC_DECIMALS);
  const price = tokenPriceUsd(spentUsd, quote.tokensOutUnits, quote.decimals);
  const minTokens = sumTokenUnits([quote.minTokensOutUnits], quote.decimals);
  const tokensText = formatTokenUsd(tokens, symbol, spentUsd);
  const minTokensText = formatTokenUsd(minTokens, symbol, price === null ? null : valueUsd(minTokens, price));
  const deposit = BigInt(quote.depositUnits);
  // The CoinGecko checks for this amount, against the live Phoenix mark.
  const warnings = failedChecks(
    hedgeChecks({
      ...(row.checkInputs ?? NO_CHECK_INPUTS),
      markUsd: quote.markPriceUsd,
      apr: row.apr,
      hourlyRate: row.hourlyRate,
      amountUsd: p.amountUsd,
      tokenised: row.asset.kind === "rwa",
    })
  ).map((f) => f.reason);

  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5">
        <Leg term="Buy on Jupiter">
          ≈ {tokensText} with USDC
          <Sub>
            At least {minTokensText}, or the transaction fails. Price impact{" "}
            {formatPercent(quote.priceImpactPct, { decimals: 2 })}. {quote.route === "direct" ? "Straight from USDC to the token." : "Through more than one pool."}
          </Sub>
        </Leg>
        <Leg term="Margin on Phoenix">
          {deposit > BigInt(0) ? `Deposit ${usdc(quote.depositUnits)} USDC` : "Covered by free Phoenix collateral"}
          <Sub>Margin needed: {usdc(quote.marginUnits)} USDC.</Sub>
        </Leg>
        <Leg term="Short on Phoenix">
          {quote.baseUnits} {quote.symbol}-PERP at ≈ {formatUsd(quote.markPriceUsd)}
          <Sub>
            Fills completely at {formatUsd(quote.priceLimitUsd)} or better, or the transaction fails.{" "}
            <span className={leverageTone(quote.leverage)}>
              {formatLeverage(quote.leverage)} leverage. Liquidation at{" "}
              {quote.liquidation === null
                ? "an unknown price"
                : `${formatUsd(quote.liquidation.priceUsd)}, a ${formatPercent(quote.liquidation.rise, { decimals: 0 })} price rise away`}
              .
            </span>
          </Sub>
        </Leg>
      </dl>

      <p className="text-[13px] text-pretty">
        <b className="font-semibold">Matched sizes.</b> The spot you buy matches the short within {formatPercent(Math.abs(quote.mismatch), { decimals: 2 })} (
        {formatPercent(Math.abs(quote.worstMismatch), { decimals: 2 })} at worst, if the swap returns the minimum).
        {quote.notionalUsd < p.amountUsd && (
          <span className="text-muted-foreground">
            {" "}
            Each leg is {formatUsd(quote.notionalUsd)}: Phoenix trades whole lots of {quote.lotSize} {quote.symbol}.
          </span>
        )}
      </p>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="You spend">{formatUsd(sumTokenUnits([quote.usdcInUnits, quote.depositUnits], USDC_DECIMALS))} USDC</Row>
        <Row term="Network fee">{sol(quote.networkFeeLamports)}</Row>
      </dl>

      {warnings.length > 0 && (
        <div role="note" className="text-pretty">
          <b className="font-semibold">Check before you sign.</b>
          <ul className="mt-1 list-disc pl-5">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {row.flags.includes("marketClosed") && (
        <p role="note" className="text-pretty">
          <b className="font-semibold">US market closed.</b> {symbol}&apos;s price can jump when trading opens, and the token and the perp can drift apart until then.
        </p>
      )}

      {children}
    </div>
  );
}
