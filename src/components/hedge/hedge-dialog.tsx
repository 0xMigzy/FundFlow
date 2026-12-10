"use client";

import { useEffect, useId, useState } from "react";
import { Check, Minus, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { Leg, Row, Sub, TransactionDialog } from "@/components/hedge/transaction-dialog";
import { CHECK_STATE_WORD, hedgeCheckList, type CheckState } from "@/components/scanner/check-list";
import { FIELD, MarginSelect } from "@/components/scanner/parts";
import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { RiskLine } from "@/components/risk-line";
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
  networkFeesUsd,
  priceDifference,
  recommendedMinimumUsd,
  standardCapitalUsd,
  sumTokenUnits,
  unhedgedUnits,
  valueUsd,
} from "@/lib/math";
import { marginChoiceLabel, MINIMUM_MAX_FEE_SHARE, MINIMUM_WINDOW_DAYS, type SpotRow } from "@/lib/scanner-model";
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

/** "1,000" → 1000; null unless a positive amount up to $10M. */
export function parseAmountUsd(text: string): number | null {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT_USD ? n : null;
}

const MAX_AMOUNT_USD = 10_000_000;
/** A new size re-quotes once typing pauses this long. */
const REQUOTE_AFTER_MS = 600;
const FEES_CANCEL_YIELD = "At this size, fees cancel most of the yield.";

/** The recommended minimum for these fees: under a quarter of 30 days of funding + staking. */
function minimumFor(row: SpotRow, feesBps: number, fixedFeesUsd: number, stakingYield: number | null): number | null {
  return recommendedMinimumUsd({
    feesBps,
    fixedFeesUsd,
    hourlyRate: row.hourlyRate,
    stakingYield,
    windowDays: MINIMUM_WINDOW_DAYS,
    maxFeeShare: MINIMUM_MAX_FEE_SHARE,
  });
}

/** One-click hedge: size and margin with estimates → live quote and checks → preview → one wallet signature → send → confirm. */
export function HedgeDialog({
  row,
  amountUsd: initialAmountUsd,
  margin: initialMargin,
  hold,
  open,
  onOpenChange,
}: {
  row: SpotRow;
  /** The starting hedge size; holding tokens, their value (fixed). */
  amountUsd: number;
  /** "USDC" or a margin token: the margin chosen when the dialog opens. */
  margin: string;
  hold?: HeldTokens;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const choices = marginChoices(row, hold);
  const [chosen, setChosen] = useState(initialMargin);
  const [sizeText, setSizeText] = useState(formatInteger(initialAmountUsd));
  const typed = hold ? initialAmountUsd : parseAmountUsd(sizeText);
  // The size the quote is for: the typed one once typing pauses.
  const [quotedUsd, setQuotedUsd] = useState(initialAmountUsd);
  useEffect(() => {
    if (typed === null || typed === quotedUsd) return;
    const timer = setTimeout(() => setQuotedUsd(typed), REQUOTE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [typed, quotedUsd]);
  const amountUsd = typed ?? quotedUsd;

  const option = choices.options.find((o) => o.margin === chosen) ?? (choices.usdc ? null : choices.options[0]);
  const margin = option?.margin ?? USDC;
  const est = estimate(row, option, amountUsd, hold);
  const symbol = row.asset.symbol;
  const kind = option?.kind ?? "standard";
  // Recommended: the best return on capital among the margins that can be built now (USDC always can).
  const all = [...(choices.usdc ? [null] : []), ...choices.options];
  const recommended = all
    .filter((o) => o === null || o.buildable)
    .reduce<{ margin: string; roc: number } | null>((best, o) => {
      const roc = estimate(row, o, amountUsd, hold).returnOnCapital ?? -Infinity;
      return !best || roc > best.roc ? { margin: o?.margin ?? USDC, roc } : best;
    }, null)?.margin;
  const marginOptions = all.map((o) =>
    o === null
      ? { value: USDC, label: marginChoiceLabel({ margin: USDC, buildable: true, row: { kind: "standard" } }, recommended === USDC) }
      : { value: o.margin, label: marginChoiceLabel({ margin: o.margin, buildable: o.buildable, row: { kind: o.kind } }, recommended === o.margin) }
  );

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
        amountUsd: quotedUsd,
        margin: option ? option.margin : "usdc",
        ...(hold ? { hold: { mint: hold.mint, units: hold.units } } : {}),
      }}
      unavailable={
        option && !option.buildable
          ? `${option.margin} margin opens after mainnet test. These figures are estimates; it can't be signed yet.`
          : typed === null
            ? "Enter a size up to $10,000,000."
            : null
      }
      header={(step) =>
        step === "done" ? null : (
          <Estimates
            row={row}
            amountUsd={amountUsd}
            hold={hold}
            est={est}
            marginOptions={marginOptions}
            margin={margin}
            onMargin={setChosen}
            sizeText={sizeText}
            sizeValid={typed !== null}
            onSize={setSizeText}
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

/** Everything known before the quote: size, margin, four figures, why it's safe, the steps and the fees. */
function Estimates({
  row,
  amountUsd,
  hold,
  est,
  marginOptions,
  margin,
  onMargin,
  sizeText,
  sizeValid,
  onSize,
  locked,
}: {
  row: SpotRow;
  amountUsd: number;
  hold: HeldTokens | undefined;
  est: Estimate;
  marginOptions: { value: string; label: string }[];
  margin: string;
  onMargin: (margin: string) => void;
  sizeText: string;
  sizeValid: boolean;
  onSize: (text: string) => void;
  /** The wallet is open or the transaction is on its way: size and margin can't change now. */
  locked: boolean;
}) {
  const ids = useId();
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
  const staking: { value: string; sub: React.ReactNode } =
    option === null
      ? { value: "None", sub: "USDC doesn't stake" }
      : option.stakingYield !== null
        ? { value: formatPercent(option.stakingYield, { signed: true }), sub: <CoinGeckoCredit className="inline">30-day, via</CoinGeckoCredit> }
        : option.exchangeRate === null
          ? { value: "None", sub: `${option.margin} doesn't stake` }
          : { value: "No data", sub: <CoinGeckoCredit className="inline">via</CoinGeckoCredit> };

  return (
    <div className="flex flex-col gap-3">
      <fieldset disabled={locked} className="flex flex-col gap-2 disabled:opacity-60">
        <legend className="sr-only">Size and margin</legend>
        {!hold && (
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
            <label htmlFor={`${ids}-size`}>Size</label>
            <div className="relative">
              <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 font-mono text-foreground">
                $
              </span>
              <input
                id={`${ids}-size`}
                inputMode="decimal"
                value={sizeText}
                onChange={(e) => onSize(e.target.value)}
                aria-invalid={!sizeValid}
                aria-describedby={sizeValid ? undefined : `${ids}-size-error`}
                className={cn(
                  FIELD,
                  "h-9 w-[130px] pr-2.5 pl-6 font-mono text-[15px] text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive max-sm:h-11"
                )}
              />
            </div>
            {!sizeValid && (
              <span id={`${ids}-size-error`} className="text-destructive">
                Enter an amount up to $10,000,000
              </span>
            )}
          </div>
        )}
        {marginOptions.length > 1 ? (
          <MarginSelect id={`${ids}-margin`} value={margin} options={marginOptions} onChange={onMargin} />
        ) : (
          <p className="text-[13px] text-muted-foreground">
            Margin: <b className="font-medium text-foreground">{marginOptions[0]?.label ?? margin}</b>
          </p>
        )}
      </fieldset>

      <dl className="grid grid-cols-2 gap-2">
        <Tile
          label="Return on capital"
          sub={est.returnOnCapital === null ? "Needs the fees figure" : `${formatInteger(HOLD_DAYS)}-day hold, after fees`}
          className="col-span-2"
        >
          {est.returnOnCapital === null ? (
            "—"
          ) : (
            <span className={est.returnOnCapital < 0 ? "text-destructive" : "text-positive"}>{formatPercent(est.returnOnCapital, { signed: true })}</span>
          )}
        </Tile>
        <Tile label="Funding APR (Phoenix)" sub={`Short ${est.perp}, right now`}>
          {formatPercent(row.apr, { signed: true })}
        </Tile>
        <Tile label="Staking" sub={staking.sub}>
          <span className={option?.stakingYield != null ? "text-positive" : undefined}>{staking.value}</span>
        </Tile>
        <Tile
          label="Capital needed"
          sub={option ? `${hold ? "Your" : "The"} ${option.margin} + ${topUp} USDC` : `${hold ? `Your ${hold.symbol}` : "The spot"} + ${usd} USDC margin`}
          className="col-span-2"
        >
          {formatUsd(est.capitalUsd)}
        </Tile>
      </dl>

      <section aria-labelledby={`${ids}-safe`} className="rounded-lg border p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 id={`${ids}-safe`} className="text-sm font-semibold">
            Why this is safe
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
        <CoinGeckoCredit className="mt-2">Checks via</CoinGeckoCredit>
      </section>

      <RiskLine />

      <section aria-labelledby={`${ids}-steps`} className="rounded-lg border p-3">
        <h3 id={`${ids}-steps`} className="mb-2 text-sm font-semibold">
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

/** "Recommended minimum: $X", and the warning when the size is under it or no size gets there. */
function MinimumLine({ minimumUsd, amountUsd }: { minimumUsd: number | null; amountUsd: number }) {
  const low = minimumUsd === null || amountUsd < minimumUsd;
  return (
    <div className="text-[13px]">
      <p className="text-muted-foreground">
        {minimumUsd === null ? (
          "No size keeps fees under a quarter of 30 days' earnings"
        ) : (
          <>
            Recommended minimum: <span className="font-mono text-foreground">{formatUsd(Math.ceil(minimumUsd))}</span>
          </>
        )}
      </p>
      {low && (
        <p role="note" className="mt-1 flex items-center gap-1.5 text-warning">
          <TriangleAlert aria-hidden="true" className="size-3.5 flex-none" strokeWidth={2.5} />
          {FEES_CANCEL_YIELD}
        </p>
      )}
    </div>
  );
}

const STATE_VARIANT = { pass: "positive", warn: "warning", none: "secondary" } as const;

function StateIcon({ state }: { state: CheckState }) {
  const Icon = state === "pass" ? Check : state === "warn" ? TriangleAlert : Minus;
  return <Icon aria-hidden="true" strokeWidth={2.5} />;
}

function Tile({ label, sub, children, className }: { label: string; sub: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-lg border px-3 py-2.5", className)}>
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
  // The quote's real network fee, once to open and once to close, at the SOL price the row was priced at.
  const minimum =
    est.feesBps === null || row.solUsd === null
      ? undefined
      : minimumFor(row, est.feesBps, networkFeesUsd(quote.networkFeeLamports, 2, row.solUsd), stakingYield);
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
      {minimum !== undefined && <MinimumLine minimumUsd={minimum} amountUsd={amountUsd} />}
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
