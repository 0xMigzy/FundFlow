"use client";

import { Info } from "lucide-react";

import { checksPassed } from "@/components/earn/figures";
import { HedgeButton, ONE_CLICK_READY } from "@/components/hedge/hedge-button";
import type { Activation } from "@/components/hedge/use-phoenix-activation";
import { RemoteLogo } from "@/components/remote-logo";
import { CHECK_STATE_WORD, type CheckLine } from "@/components/scanner/check-list";
import { StarButton, TradeLink } from "@/components/scanner/parts";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Flag, SpotRow } from "@/lib/scanner-model";

/** Earn's names for the row flags ("Low liquidity", not Scan's "Thin book"). */
const FLAG_WORD: Record<Flag, string> = {
  thinBook: "Low liquidity",
  fundingFlipped: "Funding flipped",
  marketClosed: "Market closed",
};

/** Warnings shown on the row itself: flags and a margin token off its peg. */
export function criticalWarnings(row: SpotRow, lines: readonly CheckLine[]): string[] {
  const out = row.flags.map((f) => FLAG_WORD[f]);
  if (row.marginOption && lines.some((l) => l.key === "peg" && l.state === "warn")) out.push(`${row.margin} off peg`);
  return out;
}

/** Star, logo and symbol, with any critical warnings as one plain line under it. */
export function TokenCell({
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
        <div className="font-semibold">{row.asset.symbol}</div>
        {warnings.length > 0 && (
          <div className="text-xs font-medium">
            <span className="sr-only">Warning: </span>
            {warnings.join(" · ")}
          </div>
        )}
      </div>
    </div>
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

/** "4/4 passed"; hover or focus lists each CoinGecko check with its result and figure. */
export function ChecksCell({ lines }: { lines: readonly CheckLine[] }) {
  return (
    <Tooltip>
      <TooltipTrigger className="relative cursor-help whitespace-nowrap tabular-nums underline decoration-muted-foreground decoration-dotted underline-offset-4 after:absolute after:-inset-x-1 after:-inset-y-3 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        {checksPassed(lines)}
        <span className="sr-only">
          . {lines.map((l) => `${l.label}: ${CHECK_STATE_WORD[l.state]}. ${l.detail}`).join(" ")}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-[320px] flex-col items-start gap-1.5 text-pretty">
        <ul className="flex flex-col gap-1.5">
          {lines.map((l) => (
            <li key={l.key}>
              <span className="font-semibold">
                {l.label}: {CHECK_STATE_WORD[l.state]}.
              </span>{" "}
              {l.detail}
            </li>
          ))}
        </ul>
        <p>They re-run live when you open the hedge.</p>
      </TooltipContent>
    </Tooltip>
  );
}

/** The row's action: Hedge (outline), plain text for a margin not yet buildable, or Phoenix's market without one-click hedges. */
export function RowAction({ row, activation, onHedge }: { row: SpotRow; activation: Activation; onHedge: () => void }) {
  if (!ONE_CLICK_READY) {
    return (
      <TradeLink href={row.marketUrl} srText={`short ${row.asset.symbol} on Phoenix`}>
        Trade on Phoenix
      </TradeLink>
    );
  }
  if (row.marginOption && !row.marginOption.buildable) {
    return <span className="text-xs leading-snug text-muted-foreground">Opens after mainnet test</span>;
  }
  return <HedgeButton symbol={row.asset.symbol} activation={activation} disabled={false} label="Hedge" variant="outline" onHedge={onHedge} />;
}
