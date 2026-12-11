"use client";

import { useEffect, useId, useState } from "react";
import { Check, Minus, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { Leg, Row, Sub, TransactionDialog } from "@/components/hedge/transaction-dialog";
import { CHECK_STATE_WORD, hedgeCheckList, type CheckState } from "@/components/scanner/check-list";
import { FIELD } from "@/components/scanner/parts";
import { Segmented } from "@/components/scanner/segmented";
import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { RiskLine } from "@/components/risk-line";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MAX_MARGIN_PEG_GAP } from "@/lib/efficient-option";
import type { HedgeQuote } from "@/lib/hedge";
import type { Built } from "@/lib/hedge-flow";
import { failedChecks, hedgeChecks, NO_CHECK_INPUTS, type HedgeChecks } from "@/lib/hedge-checks";
import type { MarginOption } from "@/lib/hedge-row";
import {
  bpsOfUsd,
  efficientCapitalUsd,
  efficientMaxLeverage,
  efficientTopUpUsd,
  formatBps,
  formatInteger,
  formatLeverage,
  formatPercent,
  formatTokenAmount,
  formatUnits,
  formatUsd,
  formatUsdFine,
  hedgeReturn,
  liquidationPriceUsd,
  liquidationRise,
  MAX_HEDGE_LEVERAGE,
  maxLeverageAt,
  standardCapitalUsd,
  sumTokenUnits,
  unhedgedUnits,
  valueUsd,
} from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { HOLD_OPTIONS, LEVERAGE_OPTIONS, type HoldDays } from "@/lib/venues";

const USDC_DECIMALS = 6;
const SOL_DECIMALS = 9;
const TOKEN_DECIMALS_SHOWN = 6;
/** From this leverage the liquidation warning shows before signing; at MAX_HEDGE_LEVERAGE it must be ticked. */
const WARN_FROM_LEVERAGE = 3;
const USDC = "USDC";

/** "1,000" → 1000; null unless a positive amount up to $10M. */
export function parseAmountUsd(text: string): number | null {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT_USD ? n : null;
}

const MAX_AMOUNT_USD = 10_000_000;
/** A new size re-quotes once typing pauses this long. */
const REQUOTE_AFTER_MS = 600;

/** The hedge as chosen in the dialog: size, hold, margin and leverage, with everything worked out from them. */
type Plan = {
  amountUsd: number;
  holdDays: number;
  leverage: number;
  /** null: USDC margin (the Standard hedge). */
  option: MarginOption | null;
  feesBps: number | null;
  feesUsd: number | null;
  capitalUsd: number;
  /** USDC on Phoenix: the margin (Standard) or the haircut top-up (Efficient). */
  usdcOnPhoenixUsd: number;
  returnOnCapital: number | null;
  /** Efficient only: the leverage it reaches with no top-up. */
  efficientMax: number | null;
  /** The market's limit at this size (5× without Phoenix's figures). */
  marketMax: number;
  liquidation: { priceUsd: number; rise: number } | null;
  checks: HedgeChecks;
};

function plan(row: SpotRow, input: { amountUsd: number; holdDays: number; leverage: number; option: MarginOption | null }): Plan {
  const { amountUsd, holdDays, option } = input;
  const efficientMax = option ? efficientMaxLeverage(option.discountBps) : null;
  // Efficient never goes past its own max: past it, the dialog offers the Standard hedge instead.
  const leverage = efficientMax === null ? input.leverage : Math.min(input.leverage, efficientMax);
  const spotCostBps = option ? option.spotCostBps : row.usdcSpotCostBps;
  const feesBps = spotCostBps === null ? null : row.perpFeesBps + spotCostBps;
  const feesUsd = feesBps === null ? null : bpsOfUsd(amountUsd, feesBps);
  const capitalUsd = option ? efficientCapitalUsd(amountUsd, option.discountBps, leverage) : standardCapitalUsd(amountUsd, leverage);
  const stakingYield = option?.kind === "staked" ? option.stakingYield : null;
  const returnOnCapital =
    feesUsd === null ? null : hedgeReturn({ amountUsd, hourlyRate: row.hourlyRate, stakingYield, feesUsd, capitalUsd, holdDays }).returnOnCapital;
  const limits = row.leverageLimits;
  const liquidationAt =
    limits && row.markPriceUsd !== null
      ? liquidationPriceUsd({
          margin: option ? { discountBps: option.discountBps, exchangeRate: option.exchangeRate ?? 1 } : "usdc",
          entryPriceUsd: row.markPriceUsd,
          leverage,
          maintenanceFraction: limits.maintenanceFraction,
        })
      : null;
  const tokenised = !option && row.asset.kind === "rwa";
  const inputs = row.checkInputs ?? NO_CHECK_INPUTS;
  const checks = hedgeChecks({
    ...inputs,
    ...(option ? { liquidityUsd: option.exitLiquidityUsd, rwaUsd: null } : {}),
    marginPeg: option?.peg ? { symbol: option.token, limit: MAX_MARGIN_PEG_GAP, ...option.peg } : null,
    apr: row.apr,
    hourlyRate: row.hourlyRate,
    amountUsd,
    tokenised,
  });
  return {
    amountUsd,
    holdDays,
    leverage,
    option,
    feesBps,
    feesUsd,
    capitalUsd,
    usdcOnPhoenixUsd: option ? efficientTopUpUsd(amountUsd, option.discountBps, leverage) : capitalUsd - amountUsd,
    returnOnCapital,
    efficientMax,
    marketMax: limits ? maxLeverageAt(limits, amountUsd) : MAX_HEDGE_LEVERAGE,
    liquidation:
      liquidationAt !== null && row.markPriceUsd !== null
        ? { priceUsd: liquidationAt, rise: liquidationRise(liquidationAt, row.markPriceUsd) }
        : null,
    checks,
  };
}

/** One-click hedge: size, hold, margin and leverage with estimates → live quote and checks → preview → one wallet signature → send → confirm. */
export function HedgeDialog({
  row,
  amountUsd: initialAmountUsd,
  holdDays: initialHoldDays,
  leverage: initialLeverage,
  margin: initialMargin,
  review = false,
  open,
  onOpenChange,
  onSwitchToStandard,
}: {
  row: SpotRow;
  /** The starting hedge size. */
  amountUsd: number;
  holdDays: number;
  leverage: number;
  /** "USDC" or a margin token from row.marginOptions. */
  margin: string;
  /** The row needs a closer look (thin book, Phoenix only): signing asks for a confirmation. */
  review?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The Efficient hedge was asked for past its max: the dialog moved to USDC margin at this leverage. */
  onSwitchToStandard?: (leverage: number) => void;
}) {
  const [sizeText, setSizeText] = useState(formatInteger(initialAmountUsd));
  const typed = parseAmountUsd(sizeText);
  // The size the quote is for: the typed one once typing pauses.
  const [quotedUsd, setQuotedUsd] = useState(initialAmountUsd);
  useEffect(() => {
    if (typed === null || typed === quotedUsd) return;
    const timer = setTimeout(() => setQuotedUsd(typed), REQUOTE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [typed, quotedUsd]);
  const [holdDays, setHoldDays] = useState(initialHoldDays);
  const [margin, setMargin] = useState(initialMargin);
  const [leverage, setLeverage] = useState(initialLeverage);
  const [liquidationAck, setLiquidationAck] = useState(false);
  const [reviewAck, setReviewAck] = useState(false);

  const option = margin === USDC ? null : (row.marginOptions.find((o) => o.token === margin) ?? null);
  const amountUsd = typed ?? quotedUsd;
  const p = plan(row, { amountUsd, holdDays, leverage, option });
  const quotedPlan = plan(row, { amountUsd: quotedUsd, holdDays, leverage, option });
  const symbol = row.asset.symbol;
  const aboveEfficientMax = p.efficientMax !== null && leverage > p.efficientMax + 1e-9;
  const aboveMarket = !aboveEfficientMax && quotedPlan.leverage > quotedPlan.marketMax;
  const notBuildable = option !== null && !option.buildable;
  const atZeroTopUp = option !== null && p.usdcOnPhoenixUsd <= 0;
  const review_ = review ? reviewReasons(row, p.checks) : [];

  const chooseLeverage = (next: number) => {
    setLeverage(next);
    setLiquidationAck(false);
  };
  const switchToStandard = () => {
    setMargin(USDC);
    onSwitchToStandard?.(leverage);
  };
  // The highest leverage under the market's limit, to offer after a refusal.
  const lower = [...LEVERAGE_OPTIONS].reverse().find((l) => l < p.leverage && l <= p.marketMax) ?? 1;

  const unavailable =
    typed === null
      ? "Enter a size up to $10,000,000."
      : aboveEfficientMax
        ? "Pick 1× or Max for the Efficient hedge, or switch to the Standard hedge above."
        : aboveMarket
          ? limitReason(quotedPlan.marketMax, symbol)
          : notBuildable
            ? `${option.token} as margin opens after mainnet test. The figures above are estimates.`
            : null;

  const request = { symbol: row.symbol, amountUsd: quotedUsd, margin: option ? option.token : "usdc", leverage: quotedPlan.leverage };

  return (
    <TransactionDialog<HedgeQuote>
      title={`Hedge · ${symbol}`}
      description={
        option
          ? `Buy ${option.token} on Jupiter as margin on Phoenix and short ${symbol} together. If any step can't go through, none does.`
          : "Buy on Jupiter and short on Phoenix together, with USDC as margin. If any step can't go through, none does."
      }
      className="sm:max-w-lg"
      open={open}
      onOpenChange={onOpenChange}
      endpoint="/api/hedge"
      body={request}
      checkWith={{ hedge: request }}
      unavailable={unavailable}
      canSign={(p.leverage < MAX_HEDGE_LEVERAGE || liquidationAck) && (review_.length === 0 || reviewAck)}
      blockedActions={(kind) =>
        (kind === "leverage" || kind === "leverageChanged") && p.leverage > 1 ? (
          <Button variant="outline" className="h-11" onClick={() => chooseLeverage(lower)}>
            Use {formatLeverage(lower)}
          </Button>
        ) : null
      }
      header={(step, build) =>
        step === "done" ? null : (
          <Estimates
            row={row}
            p={p}
            quote={build?.quote ?? null}
            sizeText={sizeText}
            sizeValid={typed !== null}
            onSize={setSizeText}
            onHold={setHoldDays}
            onMargin={setMargin}
            requestedLeverage={leverage}
            onLeverage={chooseLeverage}
            aboveEfficientMax={aboveEfficientMax}
            onSwitchToStandard={switchToStandard}
            locked={step === "checking" || step === "signing" || step === "confirming"}
          />
        )
      }
      preview={(build) => (
        <Preview row={row} p={p} build={build}>
          <Confirmations
            symbol={symbol}
            p={p}
            liquidation={build.quote.liquidationRise ?? p.liquidation?.rise ?? null}
            atZeroTopUp={atZeroTopUp}
            liquidationAck={liquidationAck}
            onLiquidationAck={setLiquidationAck}
            review={review_}
            reviewAck={reviewAck}
            onReviewAck={setReviewAck}
          />
        </Preview>
      )}
      done={
        option
          ? `Done: you bought ${option.token} as margin on Phoenix and shorted ${symbol}. It's in your Portfolio.`
          : `Done: you bought ${symbol} on Jupiter and shorted it on Phoenix. It's in your Portfolio.`
      }
    />
  );
}

const limitReason = (max: number, symbol: string) => `Phoenix allows up to ${formatLeverage(max)} on ${symbol} at this size.`;

/** Why a review row needs a closer look: its failed checks at this size, and a thin Phoenix book. */
function reviewReasons(row: SpotRow, checks: HedgeChecks): string[] {
  const reasons = failedChecks(checks).map((f) => f.reason);
  if (row.flags.includes("thinBook")) reasons.push(`Thin Phoenix book: little ${row.asset.symbol} trades there, so getting out can cost more.`);
  return reasons;
}

/** Everything known before the quote: size, hold, margin, leverage, four figures, why it's safe and the steps. */
function Estimates({
  row,
  p,
  quote,
  sizeText,
  sizeValid,
  onSize,
  onHold,
  onMargin,
  requestedLeverage,
  onLeverage,
  aboveEfficientMax,
  onSwitchToStandard,
  locked,
}: {
  row: SpotRow;
  p: Plan;
  quote: HedgeQuote | null;
  sizeText: string;
  sizeValid: boolean;
  onSize: (text: string) => void;
  onHold: (days: number) => void;
  onMargin: (margin: string) => void;
  requestedLeverage: number;
  onLeverage: (leverage: number) => void;
  aboveEfficientMax: boolean;
  onSwitchToStandard: () => void;
  /** The wallet is open or the transaction is on its way: nothing can change now. */
  locked: boolean;
}) {
  const ids = useId();
  const { option } = p;
  const symbol = row.asset.symbol;
  const lines = hedgeCheckList(p.checks, { tokenised: !option && row.asset.kind === "rwa", margin: option?.token });
  const usd = formatUsd(p.amountUsd);
  const onPhoenix = formatUsd(p.usdcOnPhoenixUsd);
  const steps = option
    ? [
        `Swap ${usd} USDC for ${option.token} on Jupiter, straight into Phoenix as margin`,
        `Top up ${onPhoenix} USDC for Phoenix's haircut`,
        `Short ${usd} of ${symbol} on Phoenix`,
      ]
    : [`Swap ${usd} USDC for ${symbol} on Jupiter`, `Deposit ${onPhoenix} USDC on Phoenix as margin`, `Short ${usd} of ${symbol} on Phoenix`];
  // The quote's liquidation once quoted, else the estimate from the row's mark.
  const liquidation =
    quote && quote.liquidationPriceUsd !== null && quote.liquidationRise !== null
      ? { priceUsd: quote.liquidationPriceUsd, rise: quote.liquidationRise }
      : p.liquidation;

  return (
    <div className="flex flex-col gap-3">
      <fieldset disabled={locked} className="flex flex-col gap-3 disabled:opacity-60">
        <legend className="sr-only">Your hedge</legend>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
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
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span id={`${ids}-hold`}>Hold</span>
            <Segmented
              label="Hold"
              value={String(p.holdDays)}
              options={HOLD_OPTIONS.map((d: HoldDays) => ({ value: String(d), label: `${formatInteger(d)} days` }))}
              onChange={(v) => onHold(Number(v))}
            />
          </div>
          {!sizeValid && (
            <span id={`${ids}-size-error`} className="basis-full text-destructive">
              Enter an amount up to $10,000,000
            </span>
          )}
        </div>

        {row.marginOptions.length > 0 && <MarginChoice row={row} value={option?.token ?? USDC} onChange={onMargin} />}

        <LeverageChoice
          symbol={symbol}
          p={p}
          requested={requestedLeverage}
          onChange={onLeverage}
          liquidation={liquidation}
          aboveEfficientMax={aboveEfficientMax}
          onSwitchToStandard={onSwitchToStandard}
        />
      </fieldset>

      <dl className="grid grid-cols-2 gap-2">
        <Tile label="Return on capital" sub={`A year, after fees, ${formatInteger(p.holdDays)}-day hold, ${formatLeverage(p.leverage)}`}>
          {p.returnOnCapital === null ? (
            "—"
          ) : (
            <span className={p.returnOnCapital < 0 ? "text-destructive" : "text-positive"}>{formatPercent(p.returnOnCapital, { signed: true })}</span>
          )}
        </Tile>
        <Tile label="Capital needed" sub={option ? `The spot + ${onPhoenix} USDC top-up` : `The spot + ${onPhoenix} USDC margin`}>
          {formatUsd(p.capitalUsd)}
        </Tile>
        <Tile label="Funding APR (Phoenix)" sub={`Short ${symbol}, right now`}>
          {formatPercent(row.apr, { signed: true })}
        </Tile>
        {option?.kind === "staked" && option.stakingYield !== null ? (
          <Tile label="Staking" sub={`${option.token}, 30-day, via CoinGecko`}>
            {formatPercent(option.stakingYield, { signed: true })}
          </Tile>
        ) : (
          <Tile label="Fees" sub={p.feesUsd === null ? "No Jupiter quote right now" : `To get in and out · ${formatBps(p.feesBps ?? 0)}`}>
            {p.feesUsd === null ? "—" : `≈ ${formatUsdFine(p.feesUsd)}`}
          </Tile>
        )}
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
                <span className="font-medium">{l.key === "exit" && option ? `${l.label} (${option.token})` : l.label}</span>
                <Sub>{l.detail}</Sub>
              </span>
            </li>
          ))}
        </ul>
        <CoinGeckoCredit className="mt-2">Checks via</CoinGeckoCredit>
        <RiskLine className="mt-2 border-t pt-2" />
      </section>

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
        <p className="mt-2 text-[13px] text-muted-foreground">Every step fills in full, or the whole transaction reverts and nothing happens.</p>
      </section>
    </div>
  );
}

/** USDC or a margin token Phoenix takes for this perp; tokens FundFlow can't build yet are there for the estimates. */
function MarginChoice({ row, value, onChange }: { row: SpotRow; value: string; onChange: (margin: string) => void }) {
  const name = useId();
  // marginOptions lists the best staking token first.
  const recommended = row.marginOptions[0]?.kind === "staked" ? row.marginOptions[0].token : null;
  const choices = [
    { token: USDC, note: "Standard · no haircut" },
    ...row.marginOptions.map((o) => ({
      token: o.token,
      note: [o.token === recommended ? "recommended · earns staking" : o.kind === "staked" ? "earns staking" : null, o.buildable ? null : "opens after mainnet test"]
        .filter(Boolean)
        .join(" · "),
    })),
  ];
  return (
    <div role="radiogroup" aria-label="Margin" className="flex flex-col gap-1.5">
      <span className="text-[13px] text-muted-foreground">Margin</span>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {choices.map((c) => (
          <label
            key={c.token}
            className="flex min-h-11 cursor-pointer flex-col justify-center rounded-lg border px-3 py-1.5 has-checked:border-primary has-checked:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
          >
            <input type="radio" name={name} value={c.token} checked={value === c.token} onChange={() => onChange(c.token)} className="sr-only" />
            <span className="font-medium">{c.token}</span>
            {c.note && <span className="text-xs text-muted-foreground">{c.note}</span>}
          </label>
        ))}
      </div>
    </div>
  );
}

const PILL =
  "inline-flex min-h-[30px] items-center justify-center rounded-md px-3 py-1 text-sm font-medium text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm disabled:cursor-not-allowed disabled:opacity-50 focus-visible:ring-3 focus-visible:ring-ring/50 outline-none max-sm:min-h-11 max-sm:min-w-11";

/** 1×–5× (Efficient: 1× and Max; 2×+ points to the Standard hedge), liquidation price live. */
function LeverageChoice({
  symbol,
  p,
  requested,
  onChange,
  liquidation,
  aboveEfficientMax,
  onSwitchToStandard,
}: {
  symbol: string;
  p: Plan;
  requested: number;
  onChange: (leverage: number) => void;
  liquidation: { priceUsd: number; rise: number } | null;
  aboveEfficientMax: boolean;
  onSwitchToStandard: () => void;
}) {
  const ids = useId();
  const choices: { value: number; label: string }[] =
    p.efficientMax === null
      ? LEVERAGE_OPTIONS.map((l) => ({ value: l, label: formatLeverage(l) }))
      : [
          { value: 1, label: "1×" },
          { value: p.efficientMax, label: `Max ${formatLeverage(p.efficientMax)}` },
          ...LEVERAGE_OPTIONS.filter((l) => l > 1).map((l) => ({ value: l, label: formatLeverage(l) })),
        ];
  const capped = choices.some((c) => c.value > p.marketMax);
  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${ids}-label`} className="text-[13px] text-muted-foreground">
        Leverage
      </span>
      <div role="group" aria-labelledby={`${ids}-label`} className="flex w-fit flex-wrap gap-0.5 rounded-[10px] bg-muted p-[3px]">
        {choices.map((c) => (
          <button
            key={c.label}
            type="button"
            aria-pressed={Math.abs(requested - c.value) < 1e-9}
            disabled={c.value > p.marketMax}
            aria-describedby={c.value > p.marketMax ? `${ids}-cap` : undefined}
            onClick={() => onChange(c.value)}
            className={PILL}
          >
            {c.label}
          </button>
        ))}
      </div>
      {capped && (
        <p id={`${ids}-cap`} className="text-xs text-muted-foreground">
          {limitReason(p.marketMax, symbol)}
        </p>
      )}
      {aboveEfficientMax ? (
        <div role="note" className="flex flex-col items-start gap-2 rounded-lg bg-muted px-3 py-2.5 text-pretty">
          <p>The Efficient hedge already uses about $1,000–1,200 per $1,000. Higher leverage only works on the Standard hedge.</p>
          <Button variant="outline" className="h-11" onClick={onSwitchToStandard}>
            Switch to Standard at {formatLeverage(requested)}
          </Button>
        </div>
      ) : (
        <p className="text-[13px]" aria-live="polite">
          {liquidation ? (
            <>
              Liquidation at <span className="font-mono font-medium">{formatUsd(liquidation.priceUsd)}</span>
              <span className="text-muted-foreground"> · {formatPercent(liquidation.rise, { decimals: 0 })} price rise away</span>
            </>
          ) : (
            <span className="text-muted-foreground">Liquidation price shows with the quote.</span>
          )}
        </p>
      )}
    </div>
  );
}

/** What must be read (and at 5× or on a review row, ticked) before the wallet opens. */
function Confirmations({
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

const STATE_VARIANT = { pass: "positive", warn: "warning", none: "secondary" } as const;

function StateIcon({ state }: { state: CheckState }) {
  const Icon = state === "pass" ? Check : state === "warn" ? TriangleAlert : Minus;
  return <Icon aria-hidden="true" strokeWidth={2.5} />;
}

function Tile({ label, sub, children }: { label: string; sub: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border px-3 py-2.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-mono text-lg font-semibold">{children}</dd>
      <dd className="text-xs text-muted-foreground">{sub}</dd>
    </div>
  );
}

/** What the live quote fixes: exact amounts, the short's lots, margin, liquidation, the network fee, and warnings against the live mark. */
function Preview({ row, p, build, children }: { row: SpotRow; p: Plan; build: Built<HedgeQuote>; children: React.ReactNode }) {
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
