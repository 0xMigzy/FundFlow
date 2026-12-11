import Link from "next/link";
import { cn } from "cn";

import { GradeBadge } from "@/components/grade-badge";
import { RemoteLogo } from "@/components/remote-logo";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { breakEvenLabel, EXAMPLE_HOLD_DAYS } from "@/lib/earn-view";
import { formatInteger, formatPercent, formatUsdFine, perThousandPerDayUsd } from "@/lib/math";
import { earnHref, type WithReturn } from "@/lib/overview-model";
import type { SpotRow } from "@/lib/scanner-model";

/** A column header whose meaning and source show on hover or focus. */
function HeaderTip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger className="relative cursor-help underline decoration-dotted underline-offset-4 after:absolute after:-inset-x-1 after:-inset-y-3 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        {label}
      </TooltipTrigger>
      <TooltipContent className="max-w-[280px] text-pretty">{children}</TooltipContent>
    </Tooltip>
  );
}

const hold = `${formatInteger(EXAMPLE_HOLD_DAYS)}-day hold`;

/** Every Earn market, already ordered (overview-model homeTable). Phones drop Earns/yr and show risk under the token. */
export function HomeTable({ rows }: { rows: WithReturn<SpotRow>[] }) {
  return (
    <Table className="tabular-nums">
      <caption className="sr-only">Markets to earn on, lowest risk first</caption>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead scope="col">Token</TableHead>
          <TableHead scope="col" className="text-right max-sm:hidden">
            <HeaderTip label="Earns/yr">
              Net yearly return on everything deposited, after fees, over a {hold} at today&apos;s funding. Funding from Phoenix; fees
              from Phoenix and Jupiter.
            </HeaderTip>
          </TableHead>
          <TableHead scope="col" className="text-right max-sm:whitespace-normal">
            <HeaderTip label="Per $1,000/day">
              What $1,000 deposited (both legs plus margin) earns a day after fees, over a {hold} at today&apos;s funding.
            </HeaderTip>
          </TableHead>
          <TableHead scope="col" className="text-right max-sm:whitespace-normal">
            <HeaderTip label="Pays back in">Days of today&apos;s funding that pay back the fees to open and close.</HeaderTip>
          </TableHead>
          <TableHead scope="col" className="max-sm:hidden">
            <HeaderTip label="Risk">
              Graded from 7 days of Phoenix funding history and CoinGecko checks: liquidity, price gap and listing flags.
            </HeaderTip>
          </TableHead>
          <TableHead scope="col">
            <span className="sr-only">Open</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ row, returnOnCapital }) => (
          <TableRow key={row.key}>
            <TableCell>
              <span className="flex items-center gap-2">
                <RemoteLogo src={row.asset.image} size={20} />
                <span className="flex flex-col items-start gap-0.5">
                  <span className="font-medium">{row.asset.symbol}</span>
                  <span className="sm:hidden">
                    <GradeBadge state={row} labels="risk" />
                  </span>
                </span>
              </span>
            </TableCell>
            <TableCell className={cn("text-right max-sm:hidden", returnOnCapital < 0 ? "text-destructive" : "text-positive")}>{formatPercent(returnOnCapital)}</TableCell>
            <TableCell className={cn("text-right", returnOnCapital < 0 ? "text-destructive" : "text-positive")}>
              {formatUsdFine(perThousandPerDayUsd(returnOnCapital))}
            </TableCell>
            <TableCell className="text-right">{breakEvenLabel(row)}</TableCell>
            <TableCell className="max-sm:hidden">
              <GradeBadge state={row} labels="risk" />
            </TableCell>
            <TableCell className="text-right">
              <Link href={earnHref(row.asset.symbol)} className={cn(buttonVariants({ variant: "outline" }), "max-sm:min-h-11")}>
                Earn<span className="sr-only"> with {row.asset.symbol}</span>
              </Link>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
