"use client";

import { cn } from "cn";

import { solscanTransactionUrl } from "@/lib/hedge-flow";
import { historyCsv, type HistoryRow } from "@/lib/portfolio";
import type { ShareSubject } from "@/lib/share-card";

export const BOX = "rounded-md border bg-card shadow-sm";
export const TOKEN_DECIMALS_SHOWN = 4;

/**
 * A dialog Portfolio opens: close a hedge, sell a coin an earlier two-signature hedge left without a short
 * (`sale`), or withdraw idle margin.
 */
export type Action = { kind: "close"; symbol: string; sale?: boolean } | { kind: "withdraw" };

/** What Share PnL opens on. */
export type ShareTarget = { subject: ShareSubject; logoUrl: string | null };

/** Green above zero, red below. */
export const toneOf = (usd: number | null) => (usd === null || usd === 0 ? undefined : usd > 0 ? "text-positive" : "text-destructive");

/** A figure that can't be shown yet: a dash, with the reason for screen readers. */
export function Missing({ reason }: { reason: string }) {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{reason}</span>
    </>
  );
}

export function Detail({ term, tone, children }: { term: string; tone?: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[13px] text-muted-foreground">{term}</dt>
      <dd className={cn("text-sm tabular-nums", tone)}>{children}</dd>
    </div>
  );
}

/**
 * A position's links, in the order they were signed. Hedges opened or closed
 * in one transaction share one signature for both legs: one link then; those
 * from the earlier two-signature flow get one link per transaction.
 */
export function pairLinks(first: { signature: string; label: string }, second: { signature: string; label: string } | null, sharedLabel: string) {
  if (!second) return [first];
  return second.signature === first.signature ? [{ signature: first.signature, label: sharedLabel }] : [first, second];
}

/** Each open's buy and short as Solscan links. */
export function openLinks(position: { openSignatures: readonly string[]; shortSignatures: readonly string[] }) {
  return position.openSignatures.flatMap((buy, i) => {
    const n = position.openSignatures.length > 1 ? ` ${i + 1}` : "";
    const sell = position.shortSignatures[i];
    return pairLinks({ signature: buy, label: `Buy${n}` }, sell ? { signature: sell, label: `Short${n}` } : null, `Transaction${n}`);
  });
}

export function SolscanLinks({ links, context }: { links: { signature: string; label: string }[]; context: string }) {
  return links.map(({ signature, label }) => (
    <a
      key={signature}
      href={solscanTransactionUrl(signature)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-11 items-center text-[13px] underline-offset-4 hover:underline"
    >
      {label} on Solscan
      <span className="sr-only">: {context} (opens in a new tab)</span>
      <span aria-hidden="true">&nbsp;↗</span>
    </a>
  ));
}

/** Downloads `rows` as a CSV file named `name`. */
export function downloadHistory(name: string, rows: readonly HistoryRow[]): void {
  const url = URL.createObjectURL(new Blob([historyCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
