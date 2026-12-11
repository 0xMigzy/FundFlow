"use client";

import { CircleHelp, OctagonAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { badgeVariants } from "@/components/ui/badge";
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

const VARIANT = { A: "grade-a", B: "grade-b", C: "grade-c" } as const;

/** Earn's and the hedge dialog's words for a grade: never "safe", always with an icon so colour isn't the only signal. */
const RISK_LABEL = { A: "Low risk", B: "Elevated risk", C: "High risk" } as const;
const RISK_ICON = { A: ShieldCheck, B: TriangleAlert, C: OctagonAlert } as const;

function explain({ grade, status, failed, note, summary }: GradeState): string[] {
  const lines = failed.map((f) => f.reason);
  const first = [...(summary ? [summary] : []), ...(note ? [note] : [])];
  if (status === "building") {
    return [...(summary ? [summary] : []), note ?? "Grades need 7 days of hourly funding history; FundFlow is still collecting it.", ...lines];
  }
  if (grade === "A") return [...first, "Passes every check."];
  return [...first, ...lines];
}

/** Risk grade tag with the reasons in a tooltip (and for screen readers). */
export function GradeBadge({
  state,
  tone = "grade",
  labels = "grade",
}: {
  state: GradeState;
  /** "positive" draws an A like the Overview pick card's "Low risk" tag. */
  tone?: "grade" | "positive";
  /** "risk": Earn's Low / Elevated / High risk and Limited data, each with an icon. */
  labels?: "grade" | "risk";
}) {
  const reasons = explain(state);
  const { grade } = state;
  const risk = labels === "risk";
  const label = risk ? (grade === null ? "Limited data" : RISK_LABEL[grade]) : grade === null ? "Building history" : GRADE_LABEL[grade];
  const Icon = risk ? (grade === null ? CircleHelp : RISK_ICON[grade]) : null;
  const variant =
    grade === null ? "secondary" : grade === "A" && tone === "positive" ? "positive" : VARIANT[grade];

  return (
    <Tooltip>
      <TooltipTrigger
        className={cn(
          badgeVariants({ variant }),
          // An invisible hit area brings the tag up to a 44px touch target.
          "relative cursor-help overflow-visible text-[13px] after:absolute after:-inset-x-1 after:-inset-y-3"
        )}
      >
        {Icon && <Icon aria-hidden="true" />}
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

