"use client";

import { useState } from "react";
import { Check, Minus, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { Leg, Row, Sub, TransactionDialog } from "@/components/hedge/transaction-dialog";
import { CHECK_STATE_WORD, hedgeCheckList, type CheckState } from "@/components/scanner/check-list";
import { Segmented } from "@/components/scanner/segmented";
import { Badge } from "@/components/ui/badge";
import type { HedgeQuote } from "@/lib/hedge";
import type { Built } from "@/lib/hedge-flow";
import { failedChecks, hedgeChecks, NO_CHECK_INPUTS } from "@/lib/hedge-checks";
import { compareHedges, marginExitThin, MAX_MARGIN_PEG_GAP, topUpUsd, type EfficientOption } from "@/lib/efficient-option";
import { HEDGE_KIND_LABEL, type MarginOption } from "@/lib/hedge-row";
import {
  bpsOfUsd,
  breakEvenDays,
  dailyEarnedUsd,
  efficientCapitalUsd,
  formatBps,
  formatCompactUsd,
  formatDecimalDays,
  formatInteger,
  formatPercent,
  formatTokenAmount,
  formatUnits,
  formatUsd,
  formatUsdFine,
  hedgeFeesBps,
  hedgeReturn,
  priceDifference,
  standardCapitalUsd,
  sumTokenUnits,
  unhedgedUnits,
  valueUsd,
} from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { HOLD_DAYS } from "@/lib/venues";

const USDC = "USDC";
const USDC_DECIMALS = 6;
const SOL_DECIMALS = 9;
const TOKEN_DECIMALS_SHOWN = 6;

/** Tokens the wallet already holds: hedge them instead of buying the spot. */
export type HeldTokens = { mint: string; units: string; decimals: number; symbol: string };

/** What a hedge with one margin costs and earns, before any quote: from the row's figures. */
type Estimate = {
  /** The margin token; null for USDC. */
  option: MarginOption | null;
  /** The Phoenix perp shorted ("SOL" for JitoSOL). */
  perp: string;
  /** Costs to get in and out, bps; null when the margin token has no Jupiter quote. */
  feesBps: number | null;
  feesUsd: number | null;
  capitalUsd: number;
  topUpUsd: number | null;
  returnOnCapital: number | null;
};

/** The margins the dialog offers: USDC and the row's margin tokens; holding tokens, the margin they make (or USDC). */
function marginChoices(row: SpotRow, hold: HeldTokens | undefined): { usdc: boolean; options: MarginOption[] } {
  const options: MarginOption[] = [];
  for (const o of [...(row.marginOption ? [row.marginOption] : []), ...row.marginOptions]) {
    if (!options.some((x) => x.margin === o.margin)) options.push(o);
  }
  if (!hold) return { usdc: true, options };
  const held = options.filter((o) => o.mint === hold.mint);
  return held.length > 0 ? { usdc: false, options: held } : { usdc: true, options: [] };
}

function estimate(row: SpotRow, option: MarginOption | null, amountUsd: number, hold: HeldTokens | undefined): Estimate {
  // Holding the spot already: no Jupiter round trip, only the perp's costs.
  const feesBps = hold
    ? hedgeFeesBps(row.perpFeesBps, 0)
    : option === null
      ? row.marginOption === null
        ? row.feesBps
        : null
      : option.margin === row.margin
        ? row.feesBps
        : option.spotCostBps === null
          ? null
          : hedgeFeesBps(row.perpFeesBps, option.spotCostBps);
  const sides =
    feesBps === null
      ? null
      : compareHedges({ amountUsd, hourlyRate: row.hourlyRate, feesBps, holdDays: HOLD_DAYS, option: option ?? { discountBps: 0, stakingYield: null } });
  return {
    option,
    perp: option?.perpSymbol ?? row.asset.symbol,
    feesBps,
    feesUsd: feesBps === null ? null : bpsOfUsd(amountUsd, feesBps),
    capitalUsd: option ? efficientCapitalUsd(amountUsd, option.discountBps) : standardCapitalUsd(amountUsd),
    topUpUsd: option ? topUpUsd(amountUsd, option) : null,
    returnOnCapital: sides ? (option ? sides.efficient : sides.standard).returnOnCapital : null,
  };
}

/** One-click hedge: margin choice and estimates → live quote and checks → preview → one wallet signature → send → confirm. */
export function HedgeDialog({
  row,
  amountUsd,
  margin: initialMargin,
  hold,
  open,
  onOpenChange,
}: {
  row: SpotRow;
  /** The hedge size; holding tokens, their value. */
  amountUsd: number;
  /** "USDC" or a margin token: the margin chosen when the dialog opens. */
  margin: string;
  hold?: HeldTokens;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const choices = marginChoices(row, hold);
  const [chosen, setChosen] = useState(initialMargin);
  const option = choices.options.find((o) => o.margin === chosen) ?? (choices.usdc ? null : choices.options[0]);
  const margin = option?.margin ?? USDC;
  const est = estimate(row, option, amountUsd, hold);
  const symbol = row.asset.symbol;
  const kind = option?.kind ?? "standard";

  const description = hold
    ? option
      ? `The ${option.margin} you hold goes to Phoenix as margin for the short, plus a USDC top-up. Nothing is bought.`
      : `Short ${est.perp} on Phoenix against the ${hold.symbol} you hold, with USDC as margin. Nothing is bought.`
    : option
      ? `The ${option.margin} you buy on Jupiter goes straight to Phoenix as margin for the short, plus a USDC top-up.`
      : "Buy on Jupiter and short on Phoenix together, with USDC as margin.";

  return (
    <TransactionDialog<HedgeQuote>
      title={`${HEDGE_KIND_LABEL[kind]} · ${symbol}`}
      description={`${description} If any step can't go through, none does.`}
      className="sm:max-w-lg"
      open={open}
      onOpenChange={onOpenChange}
      endpoint="/api/hedge"
      body={{
        symbol: row.symbol,
        amountUsd,
        margin: option ? option.margin : "usdc",
        ...(hold ? { hold: { mint: hold.mint, units: hold.units } } : {}),
      }}
      header={(step) =>
        step === "done" ? null : (
          <Estimates
            row={row}
            amountUsd={amountUsd}
            hold={hold}
            est={est}
            margins={[...(choices.usdc ? [USDC] : []), ...choices.options.map((o) => o.margin)]}
            margin={margin}
            onMargin={setChosen}
            locked={step === "checking" || step === "signing" || step === "confirming"}
          />
        )
      }
      preview={(build) => <Preview row={row} build={build} est={est} hold={hold} />}
      done={
        hold
          ? `Done: your ${hold.symbol} is hedged with a ${est.perp} short on Phoenix. It's in your Portfolio.`
          : option
            ? `Done: your ${option.margin} is margin on Phoenix and ${est.perp} is shorted. It's in your Portfolio.`
            : `Done: you bought ${symbol} on Jupiter and shorted it on Phoenix. It's in your Portfolio.`
      }
    />
  );
}

/** Everything known before the quote: margin, four figures, the CoinGecko checks, the steps and the fees. */
function Estimates({
  row,
  amountUsd,
  hold,
  est,
  margins,
  margin,
  onMargin,
  locked,
}: {
  row: SpotRow;
  amountUsd: number;
  hold: HeldTokens | undefined;
  est: Estimate;
  margins: string[];
  margin: string;
  onMargin: (margin: string) => void;
  /** The wallet is open or the transaction is on its way: the margin can't change now. */
  locked: boolean;
}) {
  const { option } = est;
  const tokenised = row.asset.kind === "rwa";
  const checks = hedgeChecks({
    ...(row.checkInputs ?? NO_CHECK_INPUTS),
    apr: row.apr,
    hourlyRate: row.hourlyRate,
    amountUsd,
    tokenised,
  });
  const lines = hedgeCheckList(checks, { margin: option, tokenised, amountUsd });
  const usd = formatUsd(amountUsd);
  const topUp = est.topUpUsd === null ? null : formatUsd(est.topUpUsd);
  const haircut = option ? formatPercent(option.discountBps / 10_000, { decimals: 0 }) : null;
  const short = `Short ${usd} of ${est.perp} on Phoenix`;
  const steps = option
    ? [
        hold
          ? `Deposit the ${formatTokenAmount(sumTokenUnits([hold.units], hold.decimals), TOKEN_DECIMALS_SHOWN)} ${option.margin} you hold on Phoenix as margin`
          : `Swap ${usd} USDC for ${option.margin} on Jupiter, straight into your Phoenix margin`,
        `Add ${topUp} USDC on top, for Phoenix's ${haircut} haircut on ${option.margin}`,
        short,
      ]
    : [
        ...(hold ? [] : [`Swap ${usd} USDC for ${row.asset.symbol} on Jupiter`]),
        `Deposit ${usd} USDC on Phoenix as margin${hold ? `; your ${hold.symbol} stays in your wallet` : ""}`,
        short,
      ];
  const staking =
    option === null
      ? { value: "None", sub: "USDC doesn't stake" }
      : option.stakingYield !== null
        ? { value: formatPercent(option.stakingYield, { signed: true }), sub: "30-day, via CoinGecko" }
        : option.exchangeRate === null
          ? { value: "None", sub: `${option.margin} doesn't stake` }
          : { value: "No data", sub: "via CoinGecko" };

  return (
    <div className="flex flex-col gap-3">
      {margins.length > 1 ? (
        <fieldset disabled={locked} className="flex flex-wrap items-center gap-2 disabled:opacity-60">
          <legend className="sr-only">Margin</legend>
          <span aria-hidden="true" className="text-[13px] text-muted-foreground">
            Margin
          </span>
          <Segmented label="Margin" value={margin} options={margins.map((m) => ({ value: m, label: m }))} onChange={onMargin} />
        </fieldset>
      ) : (
        <p className="text-[13px] text-muted-foreground">
          Margin: <b className="font-medium text-foreground">{margin}</b>
        </p>
      )}

      <dl className="grid grid-cols-2 gap-2">
        <Tile label="Return on capital" sub={est.returnOnCapital === null ? "Needs the fees figure" : `${formatInteger(HOLD_DAYS)}-day hold, after fees`}>
          {est.returnOnCapital === null ? (
            "—"
          ) : (
            <span className={est.returnOnCapital < 0 ? "text-destructive" : "text-positive"}>{formatPercent(est.returnOnCapital, { signed: true })}</span>
          )}
        </Tile>
        <Tile
          label="Capital needed"
          sub={option ? `${hold ? "Your" : "The"} ${option.margin} + ${topUp} USDC` : `${hold ? `Your ${hold.symbol}` : "The spot"} + ${usd} USDC margin`}
        >
          {formatUsd(est.capitalUsd)}
        </Tile>
        <Tile label="Funding APR (Phoenix)" sub={`Short ${est.perp}, right now`}>
          {formatPercent(row.apr, { signed: true })}
        </Tile>
        <Tile label="Staking" sub={staking.sub}>
          <span className={option?.stakingYield != null ? "text-positive" : undefined}>{staking.value}</span>
        </Tile>
      </dl>

      <section aria-labelledby="cg-checks" className="rounded-lg border p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 id="cg-checks" className="text-sm font-semibold">
            CoinGecko checks
          </h3>
          <GradeBadge state={row} />
        </div>
        <ul className="flex flex-col gap-2">
          {lines.map((l) => (
            <li key={l.key} className="flex items-start gap-2">
              <Badge variant={STATE_VARIANT[l.state]} className="mt-0.5 min-w-[68px]">
                <StateIcon state={l.state} />
                {CHECK_STATE_WORD[l.state]}
              </Badge>
              <span>
                <span className="font-medium">{l.label}</span>
                <Sub>{l.detail}</Sub>
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted-foreground">via CoinGecko</p>
      </section>

      <section aria-labelledby="in-one-tx" className="rounded-lg border p-3">
        <h3 id="in-one-tx" className="mb-2 text-sm font-semibold">
          In one transaction
        </h3>
        <ol className="flex flex-col gap-1.5">
          {steps.map((s, i) => (
            <li key={s} className="flex items-start gap-2">
              <span
                aria-hidden="true"
                className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-xs font-semibold"
              >
                {i + 1}
              </span>
              <span>{s}</span>
            </li>
          ))}
        </ol>
      </section>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="Fees to get in and out">
          {est.feesUsd === null || est.feesBps === null ? (
            `No figure: Jupiter has no ${margin} quote`
          ) : (
            <>
              ≈ {formatUsdFine(est.feesUsd)} ({formatBps(est.feesBps)})
            </>
          )}
        </Row>
        <Row term="Phoenix withdrawal fee on close">
          <span className="font-mono">{formatUsd(0)}</span>
          <Sub>not charged (FundFlow uses Phoenix&apos;s fee-free withdrawal)</Sub>
        </Row>
      </dl>
    </div>
  );
}

const STATE_VARIANT = { pass: "positive", warn: "warning", none: "secondary" } as const;

function StateIcon({ state }: { state: CheckState }) {
  const Icon = state === "pass" ? Check : state === "warn" ? TriangleAlert : Minus;
  return <Icon aria-hidden="true" strokeWidth={2.5} />;
}

function Tile({ label, sub, children }: { label: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border px-3 py-2.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-mono text-lg font-semibold">{children}</dd>
      <dd className="text-xs text-muted-foreground">{sub}</dd>
    </div>
  );
}

/** What the live quote fixes: exact amounts, the short's lots, the network fee, and warnings against the live mark. */
function Preview({ row, build, est, hold }: { row: SpotRow; build: Built<HedgeQuote>; est: Estimate; hold: HeldTokens | undefined }) {
  const { quote } = build;
  const { amountUsd } = quote;
  const { option } = est;
  const efficient = option ? (quote.efficient ?? null) : null;
  // The spot: what you hold, or what Jupiter buys (the coin, or the margin token).
  const spotSymbol = hold ? hold.symbol : (option?.margin ?? row.asset.symbol);
  const tokens = hold ? sumTokenUnits([hold.units], hold.decimals) : sumTokenUnits([quote.spot.tokensOut], quote.spot.decimals);
  const minTokens = hold ? null : sumTokenUnits([quote.spot.minTokensOut], quote.spot.decimals);
  // Staking on a staked margin token counts here exactly as on the row: once, in Net APR and in what you earn.
  const stakingYield = option?.stakingYield ?? null;
  const dailyUsd = dailyEarnedUsd(amountUsd, row.hourlyRate, stakingYield ?? 0);
  const days = est.feesUsd === null ? null : breakEvenDays(est.feesUsd, dailyUsd);
  const parts =
    est.feesUsd === null
      ? null
      : hedgeReturn({ amountUsd, hourlyRate: row.hourlyRate, stakingYield, feesUsd: est.feesUsd, capitalUsd: est.capitalUsd, holdDays: HOLD_DAYS });
  const apr = parts?.netApr ?? null;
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
  // With a margin token the coin itself is never bought or sold: its exit liquidity is the token's (marginWarnings).
  const warnings = [
    ...failedChecks(checks)
      .filter((f) => !(option && f.check === "exitLiquidity"))
      .map((f) => f.reason),
    ...(option ? marginWarnings(option, amountUsd) : []),
  ];

  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5 rounded-lg border p-3">
        {hold ? (
          <Leg term="From your wallet">
            {formatTokenAmount(tokens, TOKEN_DECIMALS_SHOWN)} {spotSymbol} ≈ {formatUsd(amountUsd)}
            <Sub>{option ? "Deposited on Phoenix as margin for the short." : "They stay in your wallet; nothing is bought."}</Sub>
          </Leg>
        ) : (
          <Leg term="Buy on Jupiter">
            ≈ {formatTokenAmount(tokens, TOKEN_DECIMALS_SHOWN)} {spotSymbol} for {formatUsd(amountUsd)} USDC
            <Sub>
              At least {formatTokenAmount(minTokens ?? 0, TOKEN_DECIMALS_SHOWN)} {spotSymbol}, or nothing happens.
              {efficient && ` It goes straight to Phoenix as margin.`}
            </Sub>
          </Leg>
        )}
        <Leg term="Short on Phoenix">
          {quote.short.baseUnits} {est.perp} ≈ {formatUsd(shortUsd)} at {formatUsd(quote.short.markPriceUsd)}
          <Sub>
            {efficient
              ? `${efficient.margin} × ${formatTokenAmount(efficient.exchangeRate, 6)} ${est.perp} each, to the nearest ${quote.short.lotSize} ${est.perp} lot.`
              : `Rounded down to Phoenix's ${quote.short.lotSize} ${est.perp} lots.`}{" "}
            Fills completely at {formatUsd(quote.short.priceLimitUsd)} or better, or nothing happens.
          </Sub>
        </Leg>
        <Leg term={left >= 0 ? "Left unhedged" : "Shorted beyond the spot"}>
          ≈ {formatTokenAmount(Math.abs(left), TOKEN_DECIMALS_SHOWN)} {est.perp} ≈ {formatUsdFine(valueUsd(Math.abs(left), quote.short.markPriceUsd))}
          <Sub>The spot minus the rounded short; its price moves aren&apos;t hedged.</Sub>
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

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="You spend">
          {formatUnits(BigInt(quote.usdcUnits), USDC_DECIMALS)} USDC + {formatUnits(BigInt(quote.networkFeeLamports), SOL_DECIMALS)} SOL network fee
        </Row>
        <Row term="You earn">
          ≈ {formatUsdFine(dailyUsd)} a day while funding stays at {formatPercent(row.apr, { signed: true })}
          {stakingYield !== null && <> and staking at {formatPercent(stakingYield)}</>}
        </Row>
        <Row term="Fees paid back in">{days === null ? (est.feesUsd === null ? "—" : "Never at today's rate") : formatDecimalDays(days)}</Row>
        <Row term={`Net APR (${formatInteger(HOLD_DAYS)}d)`}>
          {apr === null ? (
            "—"
          ) : (
            <>
              <span className={cn("font-mono font-semibold", apr < 0 ? "text-destructive" : "text-positive")}>{formatPercent(apr, { signed: true })}</span>
              {parts && stakingYield !== null && (
                <Sub>
                  funding <span className="font-mono">{formatPercent(parts.funding)}</span> + staking{" "}
                  <span className="font-mono">{formatPercent(parts.staking)}</span>
                </Sub>
              )}
            </>
          )}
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
          <b className="font-semibold">US market closed.</b> {row.asset.symbol}&apos;s price can jump when trading opens, and the token and the perp can drift apart until then.
        </p>
      )}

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
