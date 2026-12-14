"use client";

import { useId, useState } from "react";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { parsePercentInput, percentInputText } from "@/components/scan/figures";
import { FIELD } from "@/components/scanner/parts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const FOCUS = "focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

/** A filter-row control: 36px, 44px on phones. */
export const CONTROL = cn(FIELD, "inline-flex flex-none items-center gap-1.5 rounded-md px-3 text-sm font-medium whitespace-nowrap", FOCUS);

/** The filter row: one line on wide screens; narrower, it scrolls sideways. */
export const FILTER_ROW = "relative -mx-4 flex items-center gap-2 overflow-x-auto px-4 py-0.5 [scrollbar-width:thin] xl:mx-0 xl:flex-wrap xl:overflow-visible xl:px-0";

export type Option<T extends string> = { value: T; label: string; hint?: string };

/** A single-choice dropdown: the trigger shows the chosen option (or, `compact`, only the label); picking one closes the menu. */
export function ChoiceMenu<T extends string>({
  label,
  compact,
  value,
  options,
  onChange,
}: {
  label: string;
  compact?: boolean;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
}) {
  const chosen = options.find((o) => o.value === value) ?? options[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger title={compact ? `${label}: ${chosen.label}` : undefined} className={cn(CONTROL, "hover:bg-muted data-popup-open:bg-muted")}>
        {compact ? (
          <>
            {label}
            <span className="font-normal text-muted-foreground">{chosen.label}</span>
          </>
        ) : (
          <>
            {chosen.label}
            <span className="sr-only">, {label}</span>
          </>
        )}
        <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={label} className="w-auto min-w-44">
        <DropdownMenuRadioGroup value={value} onValueChange={(next: T) => onChange(next)}>
          {options.map((o) => (
            <DropdownMenuRadioItem key={o.value} value={o.value} closeOnClick className="min-h-9 max-sm:min-h-11">
              <span className="flex flex-col">
                {o.label}
                {o.hint && <span className="text-xs text-muted-foreground">{o.hint}</span>}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** An on/off filter: purple when on. */
export function ToggleChip({ on, onChange, children, title }: { on: boolean; onChange: (on: boolean) => void; children: React.ReactNode; title?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      onClick={() => onChange(!on)}
      className={cn(CONTROL, "transition-colors duration-200", on ? "border-primary bg-accent text-accent-foreground" : "hover:bg-muted")}
    >
      {children}
    </button>
  );
}

/**
 * "Min funding APR ≥ [5] %": a numeric field in percent with a menu of
 * presets. The value changes as soon as the text is a number; leaving the
 * field puts back the value's own text.
 */
export function MinAprField({
  label,
  value,
  onChange,
  presets,
}: {
  label: string;
  /** Fraction. */
  value: number;
  onChange: (value: number) => void;
  /** Fractions. */
  presets: readonly number[];
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? percentInputText(value);
  const invalid = draft !== null && parsePercentInput(draft) === null;
  const current = percentInputText(value);
  return (
    <span
      className={cn(
        FIELD,
        "inline-flex flex-none items-center text-sm has-[input:focus-visible]:border-ring has-[input:focus-visible]:ring-3 has-[input:focus-visible]:ring-ring/50",
        invalid && "border-destructive"
      )}
    >
      <label htmlFor={id} className="cursor-text pr-1.5 pl-3 whitespace-nowrap text-muted-foreground">
        {label} ≥
      </label>
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        value={text}
        aria-invalid={invalid}
        aria-describedby={`${id}-unit`}
        onChange={(e) => {
          setDraft(e.target.value);
          const parsed = parsePercentInput(e.target.value);
          if (parsed !== null) onChange(parsed);
        }}
        onBlur={() => setDraft(null)}
        className="h-full w-10 min-w-0 bg-transparent text-right font-medium tabular-nums outline-none"
      />
      <span id={`${id}-unit`} className="pr-1 pl-0.5 font-medium">
        %
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`${label} presets`}
          className={cn("inline-flex h-full min-h-9 w-8 items-center justify-center rounded-r-md text-muted-foreground hover:bg-muted data-popup-open:bg-muted max-sm:min-h-11 max-sm:w-11", FOCUS)}
        >
          <ChevronDown aria-hidden="true" className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label={`${label} presets`} className="w-auto min-w-28">
          <DropdownMenuRadioGroup
            value={current}
            onValueChange={(next: string) => {
              setDraft(null);
              onChange(parsePercentInput(next) ?? value);
            }}
          >
            {presets.map((p) => (
              <DropdownMenuRadioItem key={p} value={percentInputText(p)} closeOnClick className="min-h-9 tabular-nums max-sm:min-h-11">
                {percentInputText(p)}%
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

/** "N of M markets", announced when it changes. */
export function ResultCount({ shown, total }: { shown: string; total: string }) {
  return (
    <span aria-live="polite" className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">
      {shown} of {total} markets
    </span>
  );
}

/** The last refresh failed: the rows are the last good data, from `fetchedAt`. */
export function RefreshWarning({ fetchedAt, refreshing, onRetry }: { fetchedAt: number; refreshing: boolean; onRetry: () => void }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-warning/40 bg-warning-bg px-3 py-2 text-sm text-warning">
      <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
      <p className="min-w-0 flex-1 text-pretty">
        Couldn&apos;t refresh. Showing data from{" "}
        <time dateTime={new Date(fetchedAt).toISOString()} suppressHydrationWarning className="tabular-nums">
          {new Date(fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </time>
        ; it may be out of date.
      </p>
      <button
        type="button"
        onClick={onRetry}
        disabled={refreshing}
        className={cn("inline-flex min-h-9 items-center rounded-md px-2 font-medium underline underline-offset-2 hover:bg-warning/10 disabled:opacity-60 max-sm:min-h-11", FOCUS)}
      >
        {refreshing ? "Retrying…" : "Try again"}
      </button>
    </div>
  );
}

/** A table's empty state: a sentence and, when one helps, a button. */
export function EmptyState({ children, action }: { children: React.ReactNode; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-input px-5 py-8 text-center animate-in fade-in duration-200">
      <p className="text-pretty text-muted-foreground">{children}</p>
      {action && (
        <button type="button" onClick={action.onClick} className={cn(CONTROL, "hover:bg-muted")}>
          {action.label}
        </button>
      )}
    </div>
  );
}

/** The first load failed: the error and Try again. */
export function LoadError({ message, refreshing, onRetry }: { message: string; refreshing: boolean; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-md border bg-card p-6 text-center">
      <p className="text-muted-foreground">{message}</p>
      <button type="button" onClick={onRetry} disabled={refreshing} className={cn(CONTROL, "hover:bg-muted disabled:opacity-60")}>
        {refreshing ? "Trying again…" : "Try again"}
      </button>
    </div>
  );
}
