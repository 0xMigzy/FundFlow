"use client";

import { useState } from "react";

import { PageHeading } from "@/components/page-heading";
import { Segmented } from "@/components/scanner/segmented";

export type View = "simple" | "pro";

const VIEWS = [
  { value: "simple", label: "Simple" },
  { value: "pro", label: "Pro" },
] as const;

/** Simple/Pro, kept in the URL as ?view=pro without a server round trip. */
export function useView(initial: View) {
  const [view, setView] = useState<View>(initial);
  const change = (next: View) => {
    setView(next);
    const url = new URL(window.location.href);
    if (next === "pro") url.searchParams.set("view", "pro");
    else url.searchParams.delete("view");
    window.history.replaceState(null, "", url);
  };
  return [view, change] as const;
}

export function ScannerHeading({
  id,
  title,
  view,
  onView,
  simpleText,
  proText,
  tight = false,
}: {
  id: string;
  title: string;
  /** Null while loading: the toggle isn't shown yet. */
  view: View | null;
  onView?: (view: View) => void;
  simpleText: string;
  proText: string;
  /** Perp + perp's design puts 6px under the title instead of 8px. */
  tight?: boolean;
}) {
  return (
    <div className={tight ? "flex flex-col gap-1.5" : "flex flex-col gap-2"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageHeading id={id}>{title}</PageHeading>
        {view && onView && <Segmented label="View" value={view} options={VIEWS} onChange={onView} itemClassName="px-3.5" />}
      </div>
      <p className="max-w-[880px] text-pretty text-muted-foreground">{view === "pro" ? proText : simpleText}</p>
    </div>
  );
}
