import { connection } from "next/server";
import Link from "next/link";
import { cn } from "cn";

import { BenchmarkNote } from "@/components/benchmark-note";
import { RemoteLogo } from "@/components/remote-logo";
import { buttonVariants } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { getBiggestMoves } from "@/lib/discover";
import type { Move } from "@/lib/discover-model";
import { aprDifferencePoints, formatPercent, formatPoints } from "@/lib/math";

/** "shorts are paid 58% a year" or "shorts pay 12% a year". */
function whoPays(apr: number): string {
  return apr >= 0
    ? `shorts are paid ${formatPercent(apr, { decimals: 0 })} a year`
    : `shorts pay ${formatPercent(-apr, { decimals: 0 })} a year`;
}

function describe(move: Move): { label: string; tone: string; text: string } {
  const venue = move.market.venue.name;
  const now = move.market.apr;
  if (move.flipped) {
    return {
      label: "Flipped",
      tone: "text-warning",
      text: now < 0 ? `On ${venue}, shorts now pay longs` : `On ${venue}, ${whoPays(now)} again`,
    };
  }
  const up = move.changePoints > 0;
  return {
    label: `${up ? "Up" : "Down"} ${formatPoints(move.changePoints)}`,
    tone: up ? "text-positive" : "text-muted-foreground",
    text: `On ${venue}, ${whoPays(now)}, ${up ? "up" : "down"} from ${formatPercent(move.thenApr, { decimals: 0 })} yesterday`,
  };
}

export async function BiggestMovesList() {
  await connection();
  const moves = await getBiggestMoves();

  if (moves === null || moves.length === 0) {
    return (
      <Empty className="border p-6">
        <EmptyHeader>
          <EmptyTitle>{moves === null ? "Collecting funding history" : "No big moves today"}</EmptyTitle>
          <EmptyDescription>
            {moves === null
              ? "Moves appear once FundFlow has stored funding rates from 24 hours ago."
              : "No funding rate moved by a point or more in the last 24 hours."}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Link href="/methodology" className={buttonVariants({ variant: "outline" })}>
            How the data works
          </Link>
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <ul>
      {moves.map((move) => {
        const { label, tone, text } = describe(move);
        return (
          <li
            key={`${move.market.venue.id}|${move.market.symbol}`}
            className="flex items-center gap-3 border-t py-2.5 first:border-t-0"
          >
            <RemoteLogo src={move.market.asset.image} size={24} />
            <div className="flex-1">
              <b>{move.market.asset.symbol}</b>{" "}
              <span className={cn("text-[13px] font-medium", tone)}>· {label}</span>
              <div className="text-[13px] text-muted-foreground">{text}</div>
              <BenchmarkNote
                benchmark={move.benchmark}
                gapPoints={move.benchmark ? aprDifferencePoints(move.market.apr, move.benchmark.medianApr) : null}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function BiggestMovesSkeleton() {
  return (
    <ul aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <li key={i} className="flex items-center gap-3 border-t py-2.5 first:border-t-0">
          <Skeleton className="size-6 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3.5 w-64 max-w-full" />
          </div>
        </li>
      ))}
    </ul>
  );
}
