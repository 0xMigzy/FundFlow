"use client";

import { useId } from "react";

import { limitReason, USDC, type Plan } from "@/components/hedge/hedge-plan";
import { Button } from "@/components/ui/button";
import { formatLeverage, formatPercent, formatUsd } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { LEVERAGE_OPTIONS } from "@/lib/venues";

/** USDC or a margin token Phoenix takes for this perp; tokens FundFlow can't build yet are there for the estimates. */
export function MarginChoice({ row, value, onChange }: { row: SpotRow; value: string; onChange: (margin: string) => void }) {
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
            className="flex min-h-11 cursor-pointer flex-col justify-center rounded-md border px-3 py-1.5 has-checked:border-foreground has-checked:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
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

/** Segmented look (scanner/segmented.tsx): the chosen leverage outlined in the text colour on the page colour. */
const OPTION =
  "inline-flex min-h-[30px] items-center justify-center rounded-md border border-transparent px-3 py-1 text-sm font-medium text-muted-foreground aria-pressed:border-foreground aria-pressed:bg-background aria-pressed:text-foreground disabled:cursor-not-allowed disabled:opacity-50 focus-visible:ring-3 focus-visible:ring-ring/50 outline-none max-sm:min-h-11 max-sm:min-w-11";

/** 1×–5× (Efficient: 1× and Max; 2×+ points to the Standard hedge), liquidation price live. */
export function LeverageChoice({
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
      <div role="group" aria-labelledby={`${ids}-label`} className="flex w-fit flex-wrap gap-0.5 rounded-md bg-muted p-[3px]">
        {choices.map((c) => (
          <button
            key={c.label}
            type="button"
            aria-pressed={Math.abs(requested - c.value) < 1e-9}
            disabled={c.value > p.marketMax}
            aria-describedby={c.value > p.marketMax ? `${ids}-cap` : undefined}
            onClick={() => onChange(c.value)}
            className={OPTION}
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
        <div role="note" className="flex flex-col items-start gap-2 text-pretty">
          <p>The Efficient hedge already uses about $1,000–1,200 per $1,000. Higher leverage only works on the Standard hedge.</p>
          <Button variant="outline" className="h-11" onClick={onSwitchToStandard}>
            Switch to Standard at {formatLeverage(requested)}
          </Button>
        </div>
      ) : (
        <p className="text-[13px]" aria-live="polite">
          {liquidation ? (
            <>
              Liquidation at <span className="font-medium tabular-nums">{formatUsd(liquidation.priceUsd)}</span>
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
