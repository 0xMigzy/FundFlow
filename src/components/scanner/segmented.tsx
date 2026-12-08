"use client";

import { cn } from "cn";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/** The design's segmented control: muted track, card-coloured pill on the chosen option. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  itemClassName,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  itemClassName?: string;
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
      className="rounded-[10px] bg-muted p-[3px]"
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          className={cn(
            "h-auto min-h-[30px] rounded-md px-3 py-1 text-sm font-medium text-muted-foreground hover:bg-transparent aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm max-sm:min-h-11 max-sm:min-w-11",
            itemClassName
          )}
        >
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
