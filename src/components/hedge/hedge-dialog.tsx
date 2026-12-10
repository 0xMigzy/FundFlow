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
  priceDifference,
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
import type { HedgeMargin } from "@/lib/efficient-hedge-config";
import { compareHedges, marginExitThin, MAX_MARGIN_PEG_GAP, type EfficientOption } from "@/lib/efficient-option";
import type { SpotRow } from "@/lib/scanner-model";
import { HOLD_DAYS } from "@/lib/venues";


const USDC_DECIMALS = 6;
const SOL_DECIMALS = 9;
const TOKEN_DECIMALS_SHOWN = 6;

/** One-click hedge: live quote and checks → preview → one wallet signature → send → confirm. */
export function HedgeDialog({
  row,
  amountUsd,
  margin,
  open,
  onOpenChange,
}: {
  row: SpotRow;
  amountUsd: number;
  /** "usdc" for a standard hedge, or the margin token of an efficient one. */
  margin: HedgeMargin;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const efficient = margin !== "usdc";
  return (
    <TransactionDialog<HedgeQuote>
      title={efficient ? `Efficient hedge · ${row.asset.symbol}, margin: ${margin}` : `Standard hedge · ${row.asset.symbol}, USDC margin`}
      description={
        efficient
          ? `The ${margin} you buy on Jupiter goes straight to Phoenix as margin for the short, plus a USDC top-up. If any step can't go through, none does.`
          : "Buy on Jupiter and short on Phoenix together, with USDC as margin. If either leg can't go through, neither does."
      }
      open={open}
      onOpenChange={onOpenChange}
      endpoint="/api/hedge"
      body={{ symbol: row.symbol, amountUsd, margin }}
      preview={(build) => <Preview row={row} build={build} margin={margin} />}
      done={
        efficient
          ? `Done: your ${margin} is margin on Phoenix and ${row.asset.symbol} is shorted. It's in your Portfolio.`
          : `Done: you bought ${row.asset.symbol} on Jupiter and shorted it on Phoenix. It's in your Portfolio.`
      }
    />
  );
}

function Preview({ row, build, margin }: { row: SpotRow; build: Built<HedgeQuote>; margin: HedgeMargin }) {
  const { quote } = build;
  const { amountUsd } = quote;
  const symbol = row.asset.symbol;
  const efficient = margin !== "usdc" ? (quote.efficient ?? null) : null;
  // The token bought: the coin, or the margin token of an efficient hedge.
  const bought = efficient?.margin ?? symbol;
  const tokens = sumTokenUnits([quote.spot.tokensOut], quote.spot.decimals);
  const minTokens = sumTokenUnits([quote.spot.minTokensOut], quote.spot.decimals);
  const feesUsd = bpsOfUsd(amountUsd, row.feesBps);
  const dailyUsd = dailyFundingUsd(amountUsd, row.hourlyRate);
  const days = breakEvenDays(feesUsd, dailyUsd);
  const apr = netApr({ amountUsd, hourlyRate: row.hourlyRate, feesUsd, holdDays: HOLD_DAYS });
  const shortUnits = Number(quote.short.baseUnits);
  const shortUsd = valueUsd(shortUnits, quote.short.markPriceUsd);
  // Phoenix trades in whole lots: what the rounded short leaves of the spot (in the perp's units: LST × exchange rate).
  const left = unhedgedUnits(efficient ? tokens * efficient.exchangeRate : tokens, shortUnits);
  // The CoinGecko checks for this amount, against the live Phoenix mark.
  const checks = hedgeChecks({
    ...(row.checkInputs ?? NO_CHECK_INPUTS),
    markUsd: quote.short.markPriceUsd,
    apr: row.apr,
    hourlyRate: row.hourlyRate,
    amountUsd,
    tokenised: row.asset.kind === "rwa",
  });
  // Standard and efficient for this amount; without an efficient option, the efficient side goes unused.
  const sides = compareHedges({
    amountUsd,
    hourlyRate: row.hourlyRate,
    feesBps: row.feesBps,
    holdDays: HOLD_DAYS,
    option: row.efficient ?? { discountBps: 0, stakingYield: null },
  });
  const roc = efficient ? sides.efficient.returnOnCapital : sides.standard.returnOnCapital;
  const warnings = [...failedChecks(checks).map((f) => f.reason), ...(row.efficient && efficient ? marginWarnings(row.efficient, amountUsd) : [])];

  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5 rounded-lg border p-3">
        <Leg term="Buy on Jupiter">
          ≈ {formatTokenAmount(tokens, TOKEN_DECIMALS_SHOWN)} {bought} for {formatUsd(amountUsd)} USDC
          <Sub>
            At least {formatTokenAmount(minTokens, TOKEN_DECIMALS_SHOWN)} {bought}, or nothing happens.
            {efficient && ` It goes straight to Phoenix as margin.`}
          </Sub>
        </Leg>
        <Leg term="Short on Phoenix">
          {quote.short.baseUnits} {symbol} ≈ {formatUsd(shortUsd)} at {formatUsd(quote.short.markPriceUsd)}
          <Sub>
            {efficient
              ? `${efficient.margin} × ${formatTokenAmount(efficient.exchangeRate, 6)} ${symbol} each (the stake pool's rate), to the nearest ${quote.short.lotSize} ${symbol} lot.`
              : `Rounded down to Phoenix's ${quote.short.lotSize} ${symbol} lots.`}{" "}
            Fills completely at {formatUsd(quote.short.priceLimitUsd)} or better, or nothing happens.
          </Sub>
        </Leg>
        <Leg term={left >= 0 ? "Left unhedged" : "Shorted beyond the spot"}>
          ≈ {formatTokenAmount(Math.abs(left), TOKEN_DECIMALS_SHOWN)} {symbol} ≈ {formatUsdFine(valueUsd(Math.abs(left), quote.short.markPriceUsd))}
          <Sub>The spot bought minus the rounded short; its price moves aren&apos;t hedged.</Sub>
        </Leg>
        <Leg term="Margin on Phoenix">
          {efficient ? (
            <>
              The {efficient.margin}, plus {formatUnits(BigInt(efficient.topUpUsdcUnits), USDC_DECIMALS)} USDC
              <Sub>The top-up covers Phoenix&apos;s {formatPercent(efficient.discountBps / 10_000, { decimals: 0 })} haircut on {efficient.margin} as margin.</Sub>
            </>
          ) : (
            `${formatUsd(amountUsd)} USDC deposited for the short`
          )}
        </Leg>
        {efficient?.staleLiquidationPriceUsd != null && (
          <Leg term={`If ${efficient.margin}'s price feed stalls`}>
            The short liquidates at {formatUsd(efficient.staleLiquidationPriceUsd)} (
            {formatPercent(priceDifference(efficient.staleLiquidationPriceUsd, quote.short.markPriceUsd), { signed: true })})
            <Sub>Phoenix counts {efficient.margin} as 0 margin while its oracle is stale, so only the USDC top-up backs the short.</Sub>
          </Leg>
        )}
      </dl>

      {row.efficient && <HedgeComparison row={row} option={row.efficient} amountUsd={amountUsd} chosen={efficient ? "efficient" : "standard"} />}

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
        <Row term="Return on capital">
          {roc === null ? "—" : <span className="font-mono">{formatPercent(roc, { signed: true })}</span>}
          <Sub>{efficient ? `On ${formatUsd(sides.efficient.capitalUsd)}: the ${efficient.margin} and the top-up` : `On ${formatUsd(sides.standard.capitalUsd)}: the spot and the USDC margin`}</Sub>
        </Row>
        <Row term="Risk">
          <GradeBadge state={row} />
        </Row>
      </dl>

      <CoinGeckoChecks checks={checks} tokenised={row.asset.kind === "rwa"} margin={efficient && row.efficient ? row.efficient : null} amountUsd={amountUsd} />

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
          <b className="font-semibold">US market closed.</b> {symbol}&apos;s price can jump when trading opens, and the
          token and the perp can drift apart until then.
        </p>
      )}
    </div>
  );
}

const VIA = <Sub>via CoinGecko</Sub>;

/** The margin token's own checks that failed, in plain words. */
function marginWarnings(option: EfficientOption, amountUsd: number): string[] {
  const out: string[] = [];
  if (option.peg?.flagged) {
    out.push(
      `${option.margin} trades ${formatPercent(option.peg.gap, { signed: true, decimals: 2 })} from its underlying (limit ${formatPercent(MAX_MARGIN_PEG_GAP, { decimals: 1 })}) (via CoinGecko).`
    );
  }
  if (option.exitLiquidityUsd !== null && marginExitThin(option.exitLiquidityUsd, amountUsd)) {
    out.push(`Thin exit liquidity for ${option.margin}: ${formatCompactUsd(option.exitLiquidityUsd)} in the top Solana pools (via CoinGecko).`);
  }
  return out;
}

/** Standard and efficient side by side for this amount over the hold. */
function HedgeComparison({ row, option, amountUsd, chosen }: { row: SpotRow; option: EfficientOption; amountUsd: number; chosen: "standard" | "efficient" }) {
  const { standard, efficient } = compareHedges({
    amountUsd,
    hourlyRate: row.hourlyRate,
    feesBps: row.feesBps,
    holdDays: HOLD_DAYS,
    option,
  });
  const lines: { term: string; value: (s: typeof standard) => string }[] = [
    { term: "Capital needed", value: (s) => formatUsd(s.capitalUsd) },
    { term: `Funding (${HOLD_DAYS}d)`, value: (s) => formatUsdFine(s.fundingUsd) },
    { term: `Staking (${HOLD_DAYS}d)`, value: (s) => (s.stakingUsd > 0 ? formatUsdFine(s.stakingUsd) : "None") },
    { term: "Fees", value: (s) => formatUsdFine(s.feesUsd) },
    { term: "Return on capital", value: (s) => (s.returnOnCapital === null ? "—" : formatPercent(s.returnOnCapital, { signed: true })) },
  ];
  const head = (side: "standard" | "efficient", text: string) => (
    <th scope="col" className={cn("px-2 py-1.5 text-right font-medium", side === chosen && "text-foreground")}>
      {text}
      {side === chosen && <span className="sr-only"> (this hedge)</span>}
    </th>
  );
  return (
    <table className="w-full border-collapse rounded-lg border text-[13px]">
      <caption className="mb-1 text-left text-sm font-semibold">Standard or efficient</caption>
      <thead className="text-muted-foreground">
        <tr className="border-b">
          <td className="px-2 py-1.5" />
          {head("standard", "Standard · USDC")}
          {head("efficient", `Efficient · ${option.margin}`)}
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.term} className="border-t first:border-t-0">
            <th scope="row" className="px-2 py-1.5 text-left font-normal text-muted-foreground">
              {l.term}
            </th>
            <td className={cn("px-2 py-1.5 text-right font-mono", chosen === "standard" && "font-semibold")}>{l.value(standard)}</td>
            <td className={cn("px-2 py-1.5 text-right font-mono", chosen === "efficient" && "font-semibold")}>{l.value(efficient)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Will it last, exit liquidity, entry basis and (stocks) peg, each from CoinGecko; "No data" where it had none. */
function CoinGeckoChecks({
  checks,
  tokenised,
  margin,
  amountUsd,
}: {
  checks: HedgeChecks;
  tokenised: boolean;
  /** An efficient hedge's margin token, whose own checks are added. */
  margin: EfficientOption | null;
  amountUsd: number;
}) {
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
        {margin && (
          <>
            <Row term={`${margin.margin} peg`}>
              {margin.peg ? (
                <span className={warn(margin.peg.flagged)}>
                  {formatPercent(margin.peg.gap, { signed: true, decimals: 2 })} from its underlying
                  {margin.exchangeRate !== null && <Sub>Against SOL × the stake pool&apos;s {formatTokenAmount(margin.exchangeRate, 6)}</Sub>}
                </span>
              ) : (
                "No data"
              )}
              {VIA}
            </Row>
            <Row term={`${margin.margin} staking`}>
              {margin.stakingYield === null ? "No data" : `${formatPercent(margin.stakingYield)} a year over the last 30 days`}
              {VIA}
            </Row>
            <Row term={`${margin.margin} exit liquidity`}>
              {margin.exitLiquidityUsd === null ? (
                "No data"
              ) : (
                <span className={warn(marginExitThin(margin.exitLiquidityUsd, amountUsd))}>
                  {formatCompactUsd(margin.exitLiquidityUsd)} in the top Solana pools
                </span>
              )}
              {VIA}
            </Row>
          </>
        )}
      </dl>
    </section>
  );
}
