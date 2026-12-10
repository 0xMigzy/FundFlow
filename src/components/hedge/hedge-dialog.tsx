"use client";

import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { Leg, Row, Sub, TransactionDialog } from "@/components/hedge/transaction-dialog";
import type { HedgeQuote } from "@/lib/hedge";
import type { Built } from "@/lib/hedge-flow";
import {
  bpsOfUsd,
  breakEvenDays,
  dailyFundingUsd,
  formatBps,
  formatCompactUsd,
  formatDecimalDays,
  formatPercent,
  formatTokenAmount,
  formatUnits,
  formatUsd,
  formatUsdFine,
  netApr,
  sumTokenUnits,
  unhedgedUnits,
  valueUsd,
} from "@/lib/math";
import {
  basisText,
  failedChecks,
  hedgeChecks,
  LASTING_LABEL,
  medianText,
  NO_CHECK_INPUTS,
  type HedgeChecks,
} from "@/lib/hedge-checks";
import type { SpotRow } from "@/lib/scanner-model";
import { HOLD_DAYS } from "@/lib/venues";

const USDC_DECIMALS = 6;
const SOL_DECIMALS = 9;
const TOKEN_DECIMALS_SHOWN = 6;

/** One-click hedge: live quote and checks → preview → one wallet signature → send → confirm. */
export function HedgeDialog({
  row,
  amountUsd,
  open,
  onOpenChange,
}: {
  row: SpotRow;
  amountUsd: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <TransactionDialog<HedgeQuote>
      title={`Hedge ${row.asset.symbol} in one transaction`}
      description="Buy on Jupiter and short on Phoenix together. If either leg can't go through, neither does."
      open={open}
      onOpenChange={onOpenChange}
      endpoint="/api/hedge"
      body={{ symbol: row.symbol, amountUsd }}
      preview={(build) => <Preview row={row} build={build} />}
      done={`Done: you bought ${row.asset.symbol} on Jupiter and shorted it on Phoenix. It's in your Portfolio.`}
    />
  );
}

function Preview({ row, build }: { row: SpotRow; build: Built<HedgeQuote> }) {
  const { quote } = build;
  const { amountUsd } = quote;
  const symbol = row.asset.symbol;
  const tokens = sumTokenUnits([quote.spot.tokensOut], quote.spot.decimals);
  const minTokens = sumTokenUnits([quote.spot.minTokensOut], quote.spot.decimals);
  const feesUsd = bpsOfUsd(amountUsd, row.feesBps);
  const dailyUsd = dailyFundingUsd(amountUsd, row.hourlyRate);
  const days = breakEvenDays(feesUsd, dailyUsd);
  const apr = netApr({ amountUsd, hourlyRate: row.hourlyRate, feesUsd, holdDays: HOLD_DAYS });
  const shortUnits = Number(quote.short.baseUnits);
  const shortUsd = valueUsd(shortUnits, quote.short.markPriceUsd);
  // Phoenix trades in whole lots: what the rounded short leaves of the spot.
  const left = unhedgedUnits(tokens, shortUnits);
  // The CoinGecko checks for this amount, against the live Phoenix mark.
  const checks = hedgeChecks({
    ...(row.checkInputs ?? NO_CHECK_INPUTS),
    markUsd: quote.short.markPriceUsd,
    apr: row.apr,
    hourlyRate: row.hourlyRate,
    amountUsd,
    tokenised: row.asset.kind === "rwa",
  });
  const warnings = failedChecks(checks);

  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5 rounded-lg border p-3">
        <Leg term="Buy on Jupiter">
          ≈ {formatTokenAmount(tokens, TOKEN_DECIMALS_SHOWN)} {symbol} for {formatUsd(amountUsd)} USDC
          <Sub>
            At least {formatTokenAmount(minTokens, TOKEN_DECIMALS_SHOWN)} {symbol}, or nothing happens.
          </Sub>
        </Leg>
        <Leg term="Short on Phoenix">
          {quote.short.baseUnits} {symbol} ≈ {formatUsd(shortUsd)} at {formatUsd(quote.short.markPriceUsd)}
          <Sub>
            Rounded down to Phoenix&apos;s {quote.short.lotSize} {symbol} lots. Fills completely at{" "}
            {formatUsd(quote.short.priceLimitUsd)} or better, or nothing happens.
          </Sub>
        </Leg>
        <Leg term={left >= 0 ? "Left unhedged" : "Shorted beyond the spot"}>
          ≈ {formatTokenAmount(Math.abs(left), TOKEN_DECIMALS_SHOWN)} {symbol} ≈ {formatUsdFine(valueUsd(Math.abs(left), quote.short.markPriceUsd))}
          <Sub>The spot bought minus the rounded short; its price moves aren&apos;t hedged.</Sub>
        </Leg>
        <Leg term="Margin on Phoenix">{formatUsd(amountUsd)} USDC deposited for the short</Leg>
      </dl>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="You spend">
          {formatUnits(BigInt(quote.usdcUnits), USDC_DECIMALS)} USDC + {formatUnits(BigInt(quote.networkFeeLamports), SOL_DECIMALS)} SOL network fee
        </Row>
        <Row term="You earn">≈ {formatUsdFine(dailyUsd)} a day while funding stays at {formatPercent(row.apr, { signed: true })}</Row>
        <Row term="Fees">
          ≈ {formatUsdFine(feesUsd)} ({formatBps(row.feesBps)}) to get in and out
        </Row>
        <Row term="Fees paid back in">{days === null ? "Never at today's rate" : formatDecimalDays(days)}</Row>
        <Row term={`Net APR (${HOLD_DAYS}d)`}>
          <span className={cn("font-mono font-semibold", apr < 0 ? "text-destructive" : "text-positive")}>
            {formatPercent(apr, { signed: true })}
          </span>
        </Row>
        <Row term="Risk">
          <GradeBadge state={row} />
        </Row>
      </dl>

      <CoinGeckoChecks checks={checks} tokenised={row.asset.kind === "rwa"} />

      {warnings.length > 0 && (
        <div role="note" className="rounded-lg bg-warning-bg px-3 py-2.5 text-pretty text-warning">
          <b className="font-semibold">Check before you sign.</b>
          <ul className="mt-1 list-disc pl-5">
            {warnings.map((w) => (
              <li key={w.check}>{w.reason}</li>
            ))}
          </ul>
        </div>
      )}

      {row.flags.includes("marketClosed") && (
        <p role="note" className="rounded-lg bg-warning-bg px-3 py-2.5 text-pretty text-warning">
          <b className="font-semibold">US market closed.</b> {symbol}&apos;s price can jump when trading opens, and the
          token and the perp can drift apart until then.
        </p>
      )}
    </div>
  );
}

const VIA = <Sub>via CoinGecko</Sub>;

/** Will it last, exit liquidity, entry basis and (stocks) peg, each from CoinGecko; "No data" where it had none. */
function CoinGeckoChecks({ checks, tokenised }: { checks: HedgeChecks; tokenised: boolean }) {
  const { lasting, exitLiquidity, basis, peg } = checks;
  const warn = (flagged: boolean) => cn(flagged && "font-medium text-warning");
  return (
    <section aria-labelledby="cg-checks" className="rounded-lg border p-3">
      <h3 id="cg-checks" className="mb-2 text-sm font-semibold">
        Checks
      </h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
        <Row term="Will it last">
          {lasting ? (
            <span className={warn(lasting.verdict === "phoenixOnly")}>
              {LASTING_LABEL[lasting.verdict]}
              <Sub>{medianText(lasting)}</Sub>
            </span>
          ) : (
            "No data: under 3 ranked venues list it"
          )}
          {VIA}
        </Row>
        <Row term="Exit liquidity">
          {exitLiquidity ? (
            <span className={warn(exitLiquidity.thin)}>
              {exitLiquidity.thin ? "Thin exit liquidity: " : ""}
              {formatCompactUsd(exitLiquidity.liquidityUsd)} in the top Solana pools
              <Sub>This hedge is {formatPercent(exitLiquidity.share, { decimals: 2 })} of it</Sub>
            </span>
          ) : (
            "No data"
          )}
          {VIA}
        </Row>
        <Row term="Entry basis">
          {basis ? <span className={warn(basis.flagged)}>{basisText(basis)}</span> : "No data"}
          {VIA}
        </Row>
        {tokenised && (
          <Row term="Stock peg">
            {peg ? (
              <span className={warn(peg.flagged)}>Peg gap {formatPercent(peg.gap, { signed: true, decimals: 2 })}</span>
            ) : (
              "No data"
            )}
            {VIA}
          </Row>
        )}
      </dl>
    </section>
  );
}
