"use client";

import { useRef } from "react";
import { cn } from "cn";

import { capitalRange, efficientLeverageRange } from "@/components/earn/figures";
import { EXAMPLE_HOLD_DAYS, type HedgeType } from "@/lib/earn-view";
import { formatInteger, formatLeverage, formatUsd } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";
import { LEVERAGE_OPTIONS } from "@/lib/venues";

const TYPES = ["efficient", "standard"] as const satisfies readonly HedgeType[];

const usdRange = (r: { min: number; max: number }) => (r.min === r.max ? formatUsd(r.min) : `${formatUsd(r.min)}–${formatUsd(r.max)}`);

type CardFacts = {
  title: string;
  text: string;
  capital: string | null;
  capitalNote: string;
  leverage: string;
  assets: string;
  extra: string | null;
};

function factsFor(type: HedgeType, rows: readonly SpotRow[], efficientRows: readonly SpotRow[], amountUsd: number): CardFacts {
  const capital = capitalRange(type, efficientRows, amountUsd);
  if (type === "standard") {
    return {
      title: "Standard hedge",
      text: "Hold the purchased asset in your wallet and use USDC as collateral.",
      capital: capital && usdRange(capital),
      capitalNote: `per ${formatUsd(amountUsd)} hedged at 1×`,
      leverage: `Up to ${formatLeverage(Math.max(...LEVERAGE_OPTIONS))}, within each market's Phoenix limit`,
      assets:
        rows.length === 0
          ? "No Phoenix market pays shorts right now"
          : `${formatInteger(rows.length)} Phoenix ${rows.length === 1 ? "market" : "markets"} with a Jupiter spot asset`,
      extra: null,
    };
  }
  const lev = efficientLeverageRange(efficientRows);
  const perps = [...new Set(efficientRows.map((r) => r.marginOption?.perpSymbol ?? r.asset.symbol))];
  const staked = [...new Set(efficientRows.filter((r) => r.kind === "staked").map((r) => r.margin))];
  return {
    title: "Efficient hedge",
    text: "Use your purchased asset as collateral, reducing the capital required.",
    capital: capital && usdRange(capital),
    capitalNote: `per ${formatUsd(amountUsd)} hedged, by margin token`,
    leverage: lev
      ? `≈${lev.min === lev.max ? formatLeverage(lev.min) : `${formatLeverage(lev.min)}–${formatLeverage(lev.max)}`} by token`
      : "Not available right now",
    assets: perps.length === 0 ? "No eligible markets right now" : perps.join(" · "),
    extra: staked.length > 0 ? `Earns staking rewards too with ${staked.join(" or ")}` : null,
  };
}

/** The two hedge types as a radio group: arrow keys move, the whole card selects. */
export function HedgeTypeCards({
  value,
  onChange,
  rows,
  efficientRows,
  amountUsd,
}: {
  value: HedgeType;
  onChange: (type: HedgeType) => void;
  rows: readonly SpotRow[];
  efficientRows: readonly SpotRow[];
  amountUsd: number;
}) {
  const refs = useRef<Record<HedgeType, HTMLButtonElement | null>>({ efficient: null, standard: null });
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const next = TYPES[(TYPES.indexOf(value) + 1) % TYPES.length];
    onChange(next);
    refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Hedge type" onKeyDown={onKeyDown} className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {TYPES.map((type) => {
        const f = factsFor(type, rows, efficientRows, amountUsd);
        const selected = value === type;
        return (
          <button
            key={type}
            ref={(el) => {
              refs.current[type] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(type)}
            className={cn(
              "flex h-full flex-col gap-3 rounded-xl border bg-card p-4 text-left shadow-xs transition-colors motion-reduce:transition-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
              selected ? "border-primary bg-accent/60 dark:bg-accent/10" : "border-border hover:border-input hover:bg-muted/40"
            )}
          >
            <span className="flex items-start justify-between gap-3">
              <span className="flex flex-col gap-0.5">
                <span className="font-semibold">{f.title}</span>
                <span className="text-sm text-pretty text-muted-foreground">{f.text}</span>
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  "mt-0.5 flex size-[18px] flex-none items-center justify-center rounded-full border-2",
                  selected ? "border-primary" : "border-input"
                )}
              >
                {selected && <span className="size-2 rounded-full bg-primary" />}
              </span>
            </span>
            <span className="flex flex-col">
              <span className="text-xs text-muted-foreground">Estimated capital</span>
              <span className="font-mono text-xl font-semibold tabular-nums">{f.capital ?? "—"}</span>
              <span className="text-xs text-muted-foreground">{f.capitalNote}</span>
            </span>
            <span className="mt-auto grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <span className="text-muted-foreground">Max leverage</span>
              <span>{f.leverage}</span>
              <span className="text-muted-foreground">Returns shown</span>
              <span>For an example {formatInteger(EXAMPLE_HOLD_DAYS)}-day hold; close any time</span>
              <span className="text-muted-foreground">Assets</span>
              <span>{f.assets}</span>
              {f.extra && (
                <>
                  <span className="text-muted-foreground">Staking</span>
                  <span>{f.extra}</span>
                </>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
