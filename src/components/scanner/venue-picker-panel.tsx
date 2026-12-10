"use client";

import { useId, useState } from "react";
import { Check, ChevronDown, Minus } from "lucide-react";
import { cn } from "cn";

import { SearchField } from "@/components/scanner/parts";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { VenueIcon } from "@/components/venue-icon";
import { formatCompactUsd, formatInteger } from "@/lib/math";
import { VENUE_STATUS_LABEL, type PairVenueInfo } from "@/lib/pair-data";
import {
  canClearSection,
  canTurnOff,
  countOn,
  matchVenues,
  SECTION_LABEL,
  SECTIONS,
  sectionState,
  SOLANA_REQUIRED_REASON,
  toggleSection,
  toggleVenue,
  type PickerVenue,
  type SectionState,
  type VenueSection,
} from "@/lib/venue-picker";

type Row = PickerVenue & PairVenueInfo;

/** The 16px box inside a 44px checkbox: ticked, empty, or mixed (a dash). */
function Box({ state }: { state: SectionState | boolean }) {
  const on = state === true || state === "all";
  const mixed = state === "mixed";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border",
        on || mixed ? "border-foreground bg-foreground text-background" : "border-input bg-card"
      )}
    >
      {on && <Check className="size-3" strokeWidth={3} />}
      {mixed && <Minus className="size-3" strokeWidth={3} />}
    </span>
  );
}

const ROW =
  "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** A button that is a checkbox, with a tooltip saying why it can't be unticked when `locked`. */
function CheckboxButton({
  checked,
  locked,
  onToggle,
  label,
  children,
  className,
}: {
  checked: boolean | "mixed";
  locked: boolean;
  onToggle: () => void;
  label?: string;
  children: React.ReactNode;
  className?: string;
}) {
  const reasonId = useId();
  const props = {
    type: "button" as const,
    role: "checkbox",
    "aria-checked": checked,
    "aria-label": label,
    "aria-disabled": locked || undefined,
    "aria-describedby": locked ? reasonId : undefined,
    onClick: locked ? undefined : onToggle,
    className: cn(ROW, locked && "cursor-not-allowed", className),
  };
  if (!locked) return <button {...props}>{children}</button>;
  return (
    <Tooltip>
      <TooltipTrigger {...props}>
        {children}
        <span id={reasonId} className="sr-only">
          {SOLANA_REQUIRED_REASON}
        </span>
      </TooltipTrigger>
      <TooltipContent>{SOLANA_REQUIRED_REASON}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Perp + perp venues in three sections (Solana, CEX, Perp DEX): a section
 * checkbox (mixed when some are ticked), a collapse chevron and a count per
 * section, one checkbox per venue, and a search across all of them.
 */
export function VenuePickerPanel({
  id,
  venues,
  off,
  collapsed,
  onChange,
  onCollapse,
}: {
  id: string;
  venues: readonly PairVenueInfo[];
  off: ReadonlySet<string>;
  collapsed: readonly VenueSection[];
  onChange: (off: Set<string>) => void;
  onCollapse: (collapsed: VenueSection[]) => void;
}) {
  const [query, setQuery] = useState("");
  const ids = useId();
  const rows: Row[] = venues.map((v) => ({ ...v, section: v.type }));
  const shown = matchVenues(rows, query);
  const total = countOn(rows, off);

  return (
    <div
      id={id}
      role="group"
      aria-label="Venues to pair"
      className="flex basis-full flex-col gap-3 rounded-[14px] border bg-card p-3 shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <SearchField id={`${ids}-search`} value={query} onChange={setQuery} placeholder="Search venues" label="Search venues" className="w-[220px] max-sm:w-full" />
        <p role="status" className="text-sm text-muted-foreground">
          {formatInteger(total.on)} of {formatInteger(total.total)} venues
        </p>
        <button
          type="button"
          onClick={() => onChange(new Set())}
          className="ml-auto min-h-8 rounded-md px-1 text-[13px] font-semibold text-accent-foreground max-sm:min-h-11"
        >
          Show all
        </button>
      </div>

      {SECTIONS.map((section) => {
        const inSection = shown.filter((v) => v.section === section);
        if (query && inSection.length === 0) return null;
        const state = sectionState(rows, section, off);
        const count = countOn(rows, off, section);
        const open = !collapsed.includes(section) || query !== "";
        const listId = `${ids}-${section}`;
        return (
          <section key={section} aria-labelledby={`${listId}-title`} className="flex flex-col">
            <div className="flex items-center gap-1 border-b">
              <button
                type="button"
                aria-expanded={open}
                aria-controls={listId}
                onClick={() => onCollapse(open ? [...collapsed, section] : collapsed.filter((s) => s !== section))}
                className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"
              >
                <ChevronDown aria-hidden="true" className={cn("size-4 transition-transform motion-reduce:transition-none", !open && "-rotate-90")} />
                <span className="sr-only">
                  {open ? "Hide" : "Show"} {SECTION_LABEL[section]} venues
                </span>
              </button>
              <CheckboxButton
                checked={state === "all" ? true : state === "none" ? false : "mixed"}
                locked={state === "all" && !canClearSection(section)}
                onToggle={() => onChange(toggleSection(rows, section, off))}
                label={`All ${SECTION_LABEL[section]} venues`}
                className="w-auto flex-1"
              >
                <Box state={state} />
                <h2 id={`${listId}-title`} className="text-xs font-semibold tracking-[.04em] text-muted-foreground uppercase">
                  {SECTION_LABEL[section]}
                </h2>
              </CheckboxButton>
              <span className="pr-2 text-[13px] whitespace-nowrap text-muted-foreground">
                {formatInteger(count.on)} of {formatInteger(count.total)}
              </span>
            </div>
            {open && (
              <ul id={listId} className="grid grid-cols-[repeat(auto-fill,minmax(min(280px,100%),1fr))] gap-x-3 pt-1">
                {inSection.map((v) => {
                  const on = !off.has(v.id);
                  const locked = on && !canTurnOff(rows, v.id, off);
                  const tag = v.status === "ranked" ? null : VENUE_STATUS_LABEL[v.status];
                  return (
                    <li key={v.id}>
                      <CheckboxButton checked={on} locked={locked} onToggle={() => onChange(toggleVenue(rows, v.id, off))}>
                        <Box state={on} />
                        <VenueIcon name={v.name} logo={v.logo} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{v.name}</span>
                          {tag && <span className="block text-xs text-warning">{tag}</span>}
                        </span>
                        <span className="shrink-0 font-mono text-xs text-muted-foreground">
                          {v.openInterestUsd > 0 ? (
                            <>
                              <span className="sr-only">Open interest </span>
                              <span aria-hidden="true">OI </span>
                              {formatCompactUsd(v.openInterestUsd)}
                            </>
                          ) : null}
                        </span>
                      </CheckboxButton>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
