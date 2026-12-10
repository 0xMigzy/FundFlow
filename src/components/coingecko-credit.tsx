import { cn } from "cn";

/** One linked CoinGecko credit per data section: "Rates via CoinGecko", styled like the footer's credit. */
export function CoinGeckoCredit({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      {children}{" "}
      <a
        href="https://www.coingecko.com/en/api?utm_source=fundflow&utm_medium=referral"
        target="_blank"
        rel="noopener noreferrer"
        className="underline hover:text-accent-foreground max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
      >
        CoinGecko<span className="sr-only"> (opens in a new tab)</span>
      </a>
    </p>
  );
}
