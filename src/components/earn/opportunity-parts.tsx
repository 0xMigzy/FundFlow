"use client";

import { ChevronDown, Info, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { HedgeButton, ONE_CLICK_READY } from "@/components/hedge/hedge-button";
import type { Activation } from "@/components/hedge/use-phoenix-activation";
import { RemoteLogo } from "@/components/remote-logo";
import type { CheckLine } from "@/components/scanner/check-list";
import { StarButton } from "@/components/scanner/parts";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatPercent } from "@/lib/math";
import type { Flag, SpotRow } from "@/lib/scanner-model";

/** Earn's names for the row flags ("Low liquidity", not Scan's "Thin book"). */
const FLAG_WORD: Record<Flag, string> = {
  thinBook: "Low liquidity",
  fundingFlipped: "Funding flipped",
  marketClosed: "Market closed",
};

/** Warnings that stay visible with the row collapsed: flags and a margin token off its peg. */
export function criticalWarnings(row: SpotRow, lines: readonly CheckLine[]): string[] {
  const out = row.flags.map((f) => FLAG_WORD[f]);
  if (row.marginOption && lines.some((l) => l.key === "peg" && l.state === "warn")) out.push(`${row.margin} off peg`);
  return out;
}

export function AssetCell({
  row,
  warnings,
  starred,
  onStar,
}: {
  row: SpotRow;
  warnings: readonly string[];
  starred: boolean;
  onStar: () => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <StarButton starred={starred} symbol={row.asset.symbol} onToggle={onStar} />
      <RemoteLogo src={row.asset.image} size={24} />
      <div className="min-w-0">
        <div className="font-semibold">
          {row.asset.symbol}
          {row.marginOption && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{row.margin} margin</span>}
        </div>
        {warnings.map((w) => (
          <div key={w} className="mt-0.5 flex items-center gap-1 text-xs whitespace-nowrap text-warning">
            <TriangleAlert aria-hidden="true" className="size-3" strokeWidth={2.5} />
            <span>
              <span className="sr-only">Warning: </span>
              {w}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** A signed percentage, green above zero and red below; the sign carries it without colour. */
export function SignedPercent({ value, className }: { value: number | null; className?: string }) {
  if (value === null) return <span aria-label="No figure">—</span>;
  return (
    <span className={cn("font-mono tabular-nums", value > 0 ? "text-positive" : value < 0 ? "text-destructive" : undefined, className)}>
      {formatPercent(value, { signed: true })}
    </span>
  );
}

/** An info icon with a tooltip, reachable by keyboard. */
export function InfoTip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger
        aria-label={label}
        className="relative inline-flex size-4 items-center justify-center rounded-full text-muted-foreground after:absolute after:-inset-3 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <Info aria-hidden="true" className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent className="max-w-[280px] text-pretty">{children}</TooltipContent>
    </Tooltip>
  );
}

/** The row's actions: Hedge (when one-click hedges are set up) and the details chevron. */
export function RowActions({
  row,
  activation,
  sizeValid,
  expanded,
  detailsId,
  onHedge,
  onToggle,
}: {
  row: SpotRow;
  activation: Activation;
  sizeValid: boolean;
  expanded: boolean;
  detailsId: string;
  onHedge: () => void;
  onToggle: () => void;
}) {
  const buildable = !row.marginOption || row.marginOption.buildable;
  return (
    <div className="flex items-center justify-end gap-2 max-md:[&>:first-child]:flex-1">
      {ONE_CLICK_READY &&
        (buildable ? (
          <HedgeButton symbol={row.asset.symbol} activation={activation} disabled={!sizeValid} label="Hedge" onHedge={onHedge} />
        ) : (
          // Not a button: this margin can't be signed until FundFlow's mainnet test, so purple stays for actions you can take.
          <span className="max-w-[9rem] text-right text-xs leading-snug text-muted-foreground max-md:max-w-none max-md:text-left">
            Opens after mainnet test
          </span>
        ))}
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={onToggle}
        className="inline-flex size-[38px] flex-none items-center justify-center rounded-lg border border-input hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-md:size-11"
      >
        <ChevronDown aria-hidden="true" className={cn("size-4 transition-transform motion-reduce:transition-none", expanded && "rotate-180")} />
        <span className="sr-only">
          {expanded ? "Hide" : "Show"} details for {row.asset.symbol}
          {row.marginOption ? ` with ${row.margin} margin` : ""}
        </span>
      </button>
    </div>
  );
}
