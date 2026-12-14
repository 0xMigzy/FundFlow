"use client";

import { useId, useState } from "react";
import { Check, ChevronDown, Minus } from "lucide-react";
import { cn } from "cn";

import { SearchField } from "@/components/scanner/parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { VenueIcon } from "@/components/venue-icon";
import { formatInteger } from "@/lib/math";
import type { ExchangeKind, ScanVenue } from "@/lib/scan-routes";
import {
  comparisonVenues,
  countSelected,
  GROUP_LABEL,
  GROUPS,
  groupState,
  matchVenues,
  toggleGroup,
  toggleVenue,
  type GroupState,
} from "@/lib/venue-picker";

const FOCUS =
  "focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

const ariaChecked = (state: GroupState): boolean | "mixed" =>
  state === "all" ? true : state === "none" ? false : "mixed";

/** The 16px box of a checkbox drawn by a button: ticked or mixed (a dash) in purple, or empty. */
export function CheckBox({
  checked,
  className,
}: {
  checked: boolean | "mixed";
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border",
        checked
          ? "border-primary bg-primary text-primary-foreground"
          : "border-input bg-card",
        className,
      )}
    >
      {checked === true && <Check className="size-3" strokeWidth={3} />}
      {checked === "mixed" && <Minus className="size-3" strokeWidth={3} />}
    </span>
  );
}

const ROW = cn(
  "flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm hover:bg-muted max-sm:min-h-11",
  FOCUS,
);

/**
 * The list inside the popover and the sheet: a search, "All comparison
 * venues", then the DEX and CEX groups (each collapsible, with a tri-state
 * checkbox and a count) and one checkbox per venue with its logo.
 */
function PickerPanel({
  venues,
  selected,
  onChange,
  collapsed,
  onCollapse,
  listClassName,
}: {
  venues: readonly ScanVenue[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
  collapsed: readonly ExchangeKind[];
  onCollapse: (next: ExchangeKind[]) => void;
  listClassName?: string;
}) {
  const [query, setQuery] = useState("");
  const ids = useId();
  const shown = matchVenues(venues, query);
  const total = countSelected(venues, selected);
  const allState = groupState(venues, selected);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <SearchField
        id={`${ids}-search`}
        label="Search comparison venues"
        value={query}
        onChange={setQuery}
        placeholder="Search venues"
        className="w-full"
      />
      <div className="flex items-center gap-2 border-b pb-1">
        <button
          type="button"
          role="checkbox"
          aria-checked={ariaChecked(allState)}
          onClick={() => onChange(toggleGroup(venues, selected))}
          className={cn(ROW, "flex-1 font-medium")}
        >
          <CheckBox checked={ariaChecked(allState)} />
          All comparison venues
        </button>
        <span
          aria-live="polite"
          className="pr-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
        >
          {formatInteger(total.selected)} of {formatInteger(total.total)}
        </span>
      </div>

      <div
        className={cn(
          "flex min-h-0 flex-col gap-1 overflow-y-auto overscroll-contain",
          listClassName,
        )}
      >
        {shown.length === 0 && (
          <p className="px-2 py-3 text-sm text-muted-foreground">
            No venues match “{query.trim()}”.
          </p>
        )}
        {GROUPS.map((kind) => {
          const inGroup = shown.filter((v) => v.kind === kind);
          const count = countSelected(venues, selected, kind);
          if (
            inGroup.length === 0 &&
            (query.trim() !== "" || count.total === 0)
          )
            return null;
          const state = ariaChecked(groupState(venues, selected, kind));
          const open = !collapsed.includes(kind) || query.trim() !== "";
          const listId = `${ids}-${kind}`;
          const labelId = `${listId}-label`;
          return (
            <div
              key={kind}
              role="group"
              aria-labelledby={labelId}
              className="flex flex-col"
            >
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={listId}
                  onClick={() =>
                    onCollapse(
                      open
                        ? [...collapsed, kind]
                        : collapsed.filter((k) => k !== kind),
                    )
                  }
                  className={cn(
                    "inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted max-sm:size-11",
                    FOCUS,
                  )}
                >
                  <ChevronDown
                    aria-hidden="true"
                    className={cn(
                      "size-4 transition-transform motion-reduce:transition-none",
                      !open && "-rotate-90",
                    )}
                  />
                  <span className="sr-only">
                    {open ? "Hide" : "Show"} {GROUP_LABEL[kind]}
                  </span>
                </button>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={state}
                  aria-label={`All ${GROUP_LABEL[kind]}`}
                  onClick={() => onChange(toggleGroup(venues, selected, kind))}
                  className={cn(ROW, "flex-1")}
                >
                  <CheckBox checked={state} />
                  <span
                    id={labelId}
                    className="text-xs font-semibold text-muted-foreground"
                  >
                    {GROUP_LABEL[kind]}
                  </span>
                </button>
                <span className="pr-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                  {formatInteger(count.selected)} of{" "}
                  {formatInteger(count.total)}
                </span>
              </div>
              {open && (
                <ul id={listId} className="flex flex-col pl-6">
                  {inGroup.map((v) => {
                    const on = selected.includes(v.id);
                    const reasonId = `${ids}-${v.id}-reason`;
                    return (
                      <li key={v.id}>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={on}
                          aria-label={v.name}
                          aria-describedby={
                            v.unavailable ? reasonId : undefined
                          }
                          onClick={() =>
                            onChange(toggleVenue(venues, selected, v.id))
                          }
                          className={cn(ROW, "py-1.5")}
                        >
                          <CheckBox checked={on} />
                          <VenueIcon
                            name={v.name}
                            logo={v.logo}
                            className={cn(!on && "opacity-60")}
                          />
                          <span className="flex min-w-0 flex-col">
                            <span
                              className={cn(
                                "truncate",
                                !on && "text-muted-foreground",
                              )}
                            >
                              {v.name}
                            </span>
                            {v.unavailable && (
                              <span
                                id={reasonId}
                                className="text-xs text-pretty text-muted-foreground"
                              >
                                {v.unavailable}
                              </span>
                            )}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const TRIGGER = cn(
  "inline-flex min-h-9 items-center gap-1.5 rounded-md border border-input px-3 text-sm font-medium whitespace-nowrap hover:bg-muted data-popup-open:bg-muted max-sm:min-h-11",
  FOCUS,
);

/**
 * "Compare · N/M": the tracked venues that aren't supported, in
 * a popover from sm up and in a bottom sheet (a modal dialog) on phones. It
 * stays open while venues are ticked; Escape or a click outside closes it and
 * focus returns to the trigger.
 */
export function ComparisonVenuePicker({
  venues,
  selected,
  onChange,
}: {
  /** Every ScanVenue; the picker keeps the comparison ones. */
  venues: readonly ScanVenue[];
  /** Selected comparison venue ids. */
  selected: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const [collapsed, setCollapsed] = useState<ExchangeKind[]>([]);
  const list = comparisonVenues(venues);
  const count = countSelected(list, selected);
  const label = (
    <>
      Compare
      <span className="font-normal text-muted-foreground tabular-nums">
        <span className="sr-only"> venues, </span>
        {formatInteger(count.selected)}/{formatInteger(count.total)}
      </span>
      <ChevronDown
        aria-hidden="true"
        className="size-4 text-muted-foreground"
      />
    </>
  );
  const panel = (listClassName: string) => (
    <PickerPanel
      venues={list}
      selected={selected}
      onChange={onChange}
      collapsed={collapsed}
      onCollapse={setCollapsed}
      listClassName={listClassName}
    />
  );

  return (
    <>
      <Popover>
        <PopoverTrigger className={cn(TRIGGER, "max-sm:hidden")}>
          {label}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label="Comparison venues"
          className="w-[340px] p-2"
        >
          {panel("max-h-[min(60vh,420px)]")}
        </PopoverContent>
      </Popover>
      <Dialog>
        <DialogTrigger className={cn(TRIGGER, "sm:hidden")}>
          {label}
        </DialogTrigger>
        <DialogContent className="top-auto bottom-0 left-0 flex max-h-[85dvh] w-full max-w-full translate-x-0 translate-y-0 flex-col gap-3 rounded-b-none pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-w-full">
          <DialogHeader className="pr-10">
            <DialogTitle>Comparison venues</DialogTitle>
            <DialogDescription>
              Venues a route can pair with a supported hedge venue.
            </DialogDescription>
          </DialogHeader>
          {panel("flex-1")}
          <DialogClose
            render={<Button variant="outline" className="min-h-11 w-full" />}
          >
            Done
          </DialogClose>
        </DialogContent>
      </Dialog>
    </>
  );
}
