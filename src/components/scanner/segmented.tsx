"use client";

import { cn } from "cn";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/** Segmented control: grey track, the chosen option outlined in the text colour on the page colour (like Tabs). */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  itemClassName,
  className,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  itemClassName?: string;
  className?: string;
}) {
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      onValueChange={(next) => {
        // A segmented control always has one option chosen.
        if (next.length > 0) onChange(next[0] as T);
      }}
      spacing={0.5}
      className={cn("rounded-md bg-muted p-[3px]", className)}
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          disabled={o.disabled}
          className={cn(
            "h-auto min-h-[30px] rounded-md border border-transparent px-3 py-1 text-sm font-medium text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:border-foreground aria-pressed:bg-background aria-pressed:text-foreground disabled:opacity-50 max-sm:min-h-11 max-sm:min-w-11",
            itemClassName
          )}
        >
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
