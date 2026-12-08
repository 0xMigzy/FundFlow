"use client";

import { Hourglass } from "lucide-react";
import { cn } from "cn";

import { badgeVariants } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GRADE_LABEL, type FailedCheck, type Grade } from "@/lib/grades";

export type GradeState = {
  grade: Grade | null;
  status: "graded" | "building" | "no-quote";
  failed: FailedCheck[];
};

const VARIANT = { A: "grade-a", B: "grade-b", C: "grade-c" } as const;

function explain({ grade, status, failed }: GradeState): string[] {
  if (status === "no-quote") return ["Waiting for a Jupiter spot price, so fees can't be worked out yet."];
  const lines = failed.map((f) => f.reason);
  if (status === "building") return ["Grades need 7 days of hourly funding history; FundFlow is still collecting it.", ...lines];
  if (grade === "A") return ["Passes all four checks."];
  return lines;
}

/**
 * Risk grade with the reasons in a tooltip (and for screen readers).
 * `letter`: the Pro table's A/B/C square; otherwise a tag with its label.
 */
export function GradeBadge({
  state,
  letter = false,
  tone = "grade",
}: {
  state: GradeState;
  letter?: boolean;
  /** "positive" draws an A like the Discover card's "Low risk" tag. */
  tone?: "grade" | "positive";
}) {
  const reasons = explain(state);
  const { grade } = state;
  const label =
    grade === null ? (state.status === "no-quote" ? "No spot price" : "Building history") : GRADE_LABEL[grade];
  const variant =
    grade === null ? "secondary" : grade === "A" && tone === "positive" ? "positive" : VARIANT[grade];

  return (
    <Tooltip>
      <TooltipTrigger
        className={cn(
          badgeVariants({ variant }),
          // An invisible hit area brings the tag up to a 44px touch target.
          "relative cursor-help overflow-visible after:absolute",
          letter
            ? "size-7 justify-center rounded-md p-0 text-sm font-semibold after:-inset-2"
            : "text-[13px] after:-inset-x-1 after:-inset-y-3"
        )}
      >
        {letter ? (
          <>
            <span className="sr-only">Grade </span>
            {grade ?? <Hourglass aria-hidden="true" className="size-3.5" />}
            <span className="sr-only">, {label}</span>
          </>
        ) : (
          label
        )}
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

