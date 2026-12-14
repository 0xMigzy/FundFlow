import { cn } from "cn";

import { RemoteLogo } from "@/components/remote-logo";

/**
 * The shared market-table look (Earn scanner, Scan, Portfolio). On phones the
 * table becomes stacked rows (`.table-cards` in globals.css): give each TD a
 * `data-label` and it shows above the value.
 */
export const TABLE = "table-cards w-full border-collapse text-sm";
/** Header cell: small grey label, left-aligned; add `text-right` for numbers. */
export const TH = "h-10 px-3 text-left align-middle text-[13px] font-normal whitespace-nowrap text-muted-foreground first:pl-4 last:pr-4";
/** Body cell. */
export const TD = "px-3 py-2 align-middle first:pl-4 last:pr-4";
/** Body row: ~56px, hover tint, keyboard ring when the row itself is focusable. */
export const ROW =
  "h-14 border-t max-sm:h-auto hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

/** Small grey bordered label, e.g. a market's category. */
export function Tag({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center rounded-sm border px-1.5 text-xs leading-none font-normal whitespace-nowrap text-muted-foreground",
        className
      )}
    >
      {children}
    </span>
  );
}

/** A coin's CoinGecko logo; its first letter in a grey circle when CoinGecko has none. */
export function CoinLogo({ logo, symbol, size = 24 }: { logo: string | null; symbol: string; size?: 20 | 24 }) {
  const box = size === 20 ? "size-5" : "size-6";
  return logo ? (
    <RemoteLogo src={logo} size={size} className={box} />
  ) : (
    <span aria-hidden="true" className={cn(box, "inline-flex shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-medium")}>
      {symbol.slice(0, 1)}
    </span>
  );
}

/** Logo, "SOL / SOL PERP" and an optional tag. `name` is read to screen readers. */
export function MarketCell({ logo, symbol, name, tag }: { logo: string | null; symbol: string; name?: string; tag?: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2.5">
      <CoinLogo logo={logo} symbol={symbol} />
      <span className="font-medium whitespace-nowrap">
        {symbol} / {symbol} PERP
        {name && <span className="sr-only"> ({name})</span>}
      </span>
      {tag && <Tag>{tag}</Tag>}
    </span>
  );
}

/** A main number (tabular, optionally green or red) over a grey sub-line. */
export function TwoLine({
  main,
  sub,
  tone,
  className,
}: {
  main: React.ReactNode;
  sub?: React.ReactNode;
  tone?: "text-positive" | "text-destructive";
  className?: string;
}) {
  return (
    <span className={cn("flex flex-col", className)}>
      <span className={cn("font-medium tabular-nums", tone)}>{main}</span>
      {sub !== undefined && sub !== null && <span className="text-xs text-muted-foreground tabular-nums">{sub}</span>}
    </span>
  );
}
