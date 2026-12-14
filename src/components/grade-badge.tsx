"use client";

import { cn } from "cn";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GRADE_LABEL, type FailedCheck, type Grade } from "@/lib/grades";
import { HISTORY_HOURS } from "@/lib/history";
import { formatInteger } from "@/lib/math";

export type GradeState = {
  grade: Grade | null;
  status: "graded" | "building";
  failed: FailedCheck[];
  /** Shown first, e.g. "Grade from 2 days of data."; while building, replaces the 7-day explanation. */
  note?: string | null;
  /** The grade's facts in plain words, shown first: "Funding paid 6 of 7 days, exit liquidity $2.1M". */
  summary?: string | null;
};

/** Earn's and the hedge dialog's words for a grade: never "safe". */
const RISK_LABEL = { A: "Low risk", B: "Elevated risk", C: "High risk" } as const;

/** Risk issues shown on the line itself; the rest are in the tooltip. */
const ISSUES_SHOWN = 2;

function explain({ grade, status, failed, note, summary }: GradeState): string[] {
  const lines = failed.map((f) => f.reason);
  const first = [...(summary ? [summary] : []), ...(note ? [note] : [])];
  if (status === "building") {
    return [...(summary ? [summary] : []), note ?? "Grades need 7 days of hourly funding history. FundFlow is still collecting it.", ...lines];
  }
  if (grade === "A") return [...first, "Passes every check."];
  return [...first, ...lines];
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Risk as one short line ("High risk: thin book, market closed"), with every
 * reason in a hover/focus tooltip (and for screen readers).
 */
export function GradeBadge({
  state,
  labels = "grade",
  issues = [],
  historyHours,
}: {
  state: GradeState;
  /** "risk": Low / Elevated / High risk, or Collecting history while ungraded. */
  labels?: "grade" | "risk";
  /** Short warnings in plain words ("thin book", "market closed"), most important first. */
  issues?: readonly string[];
  /** Hours of history collected so far, for "Collecting history (N of 168 h)" while ungraded. */
  historyHours?: number | null;
}) {
  const reasons = [...issues.map(upperFirst), ...explain(state)];
  const { grade } = state;
  const building =
    historyHours === undefined || historyHours === null
      ? "Collecting history"
      : `Collecting history (${formatInteger(Math.min(historyHours, HISTORY_HOURS))} of ${formatInteger(HISTORY_HOURS)} h)`;
  const label = labels === "risk" ? (grade === null ? building : RISK_LABEL[grade]) : grade === null ? "Building history" : GRADE_LABEL[grade];
  const shown = issues.slice(0, ISSUES_SHOWN);
  const more = issues.length - shown.length;
  const line = shown.length ? `${label}: ${shown.join(", ")}${more > 0 ? ` +${formatInteger(more)}` : ""}` : label;

  return (
    <Tooltip>
      <TooltipTrigger
        className={cn(
          "relative inline cursor-help rounded-sm text-left text-sm underline decoration-dotted underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          grade === null ? "text-muted-foreground" : "text-foreground",
          // An invisible hit area brings the text up to a 44px touch target.
          "after:absolute after:-inset-x-1 after:-inset-y-3"
        )}
      >
        {line}
        <span className="sr-only">. {reasons.join(" ")}</span>
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start">
        {reasons.map((r) => (
          <p key={r}>{r}</p>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}
