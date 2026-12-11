"use client";

import { cn } from "cn";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GRADE_LABEL, type FailedCheck, type Grade } from "@/lib/grades";

export type GradeState = {
  grade: Grade | null;
  status: "graded" | "building";
  failed: FailedCheck[];
  /** Shown first, e.g. "Grade from 2 days of data."; while building, replaces the 7-day explanation. */
  note?: string | null;
  /** The grade in plain words, shown first: "B: funding paid 6 of 7 days, exit liquidity $2.1M". */
  summary?: string | null;
};

/** Earn's and the hedge dialog's words for a grade: never "safe". */
const RISK_LABEL = { A: "Low risk", B: "Elevated risk", C: "High risk" } as const;

function explain({ grade, status, failed, note, summary }: GradeState): string[] {
  const lines = failed.map((f) => f.reason);
  const first = [...(summary ? [summary] : []), ...(note ? [note] : [])];
  if (status === "building") {
    return [...(summary ? [summary] : []), note ?? "Grades need 7 days of hourly funding history; FundFlow is still collecting it.", ...lines];
  }
  if (grade === "A") return [...first, "Passes every check."];
  return [...first, ...lines];
}

/** Risk grade as plain text, with the reasons in a hover/focus tooltip (and for screen readers). */
export function GradeBadge({
  state,
  labels = "grade",
}: {
  state: GradeState;
  /** "risk": Earn's Low / Elevated / High risk and Limited data. */
  labels?: "grade" | "risk";
}) {
  const reasons = explain(state);
  const { grade } = state;
  const label =
    labels === "risk" ? (grade === null ? "Limited data" : RISK_LABEL[grade]) : grade === null ? "Building history" : GRADE_LABEL[grade];

  return (
    <Tooltip>
      <TooltipTrigger
        className={cn(
          "relative inline cursor-help text-left text-sm whitespace-nowrap underline decoration-dotted underline-offset-4",
          grade === null ? "text-muted-foreground" : "text-foreground",
          // An invisible hit area brings the text up to a 44px touch target.
          "after:absolute after:-inset-x-1 after:-inset-y-3"
        )}
      >
        {label}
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
