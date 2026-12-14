import { ArrowRight } from "lucide-react";
import { cn } from "cn";

import { NavLink } from "@/components/nav-link";
import { Stat } from "@/components/overview/stat";
import { buttonVariants } from "@/components/ui/button";
import { formatInteger } from "@/lib/math";
import { SUPPORTED_VENUE_IDS } from "@/lib/scan-routes";
import { VENUES } from "@/lib/venues";

const STATS = [
  { value: VENUES.length, label: "tracked venues", note: "Perp funding read from each venue or via CoinGecko" },
  { value: SUPPORTED_VENUE_IDS.length, label: "perp-to-perp hedge venues", note: "Phoenix, BULK, Pacifica and Backpack" },
] as const;

/** The landing hero: headline, one line, the way in, three platform facts (the last, `paying`, live); the featured market beside it. */
export function Hero({ featured, paying }: { featured: React.ReactNode; paying: React.ReactNode }) {
  return (
    <section aria-labelledby="hero-title" className="grid items-center gap-10 pt-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] max-sm:gap-8 max-sm:pt-2">
      <div className="flex flex-col items-start gap-6">
        <p className="inline-flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
          <span aria-hidden="true" className="h-px w-6 bg-muted-foreground/40" />
          Funding arbitrage on Solana
        </p>
        <h1 id="hero-title" className="text-[44px] leading-[1.08] font-semibold tracking-[-0.02em] text-balance max-sm:text-[34px]">
          Capture funding. <span className="text-muted-foreground">Hedge your exposure.</span>
        </h1>
        <p className="max-w-[520px] text-lg text-pretty text-muted-foreground max-sm:text-base">
          Find markets where funding pays, then earn it with the price risk hedged.
        </p>
        <div className="flex flex-col items-start gap-2">
          <NavLink href="/scan?tab=carry" className={cn(buttonVariants(), "group h-11 gap-2 px-5 text-[15px]")}>
            Scan markets
            <ArrowRight aria-hidden="true" className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" />
          </NavLink>
          <p className="text-[13px] text-muted-foreground">No wallet needed</p>
        </div>
        <dl className="grid w-full max-w-[560px] grid-cols-3 gap-px overflow-hidden rounded-lg border bg-border shadow-sm">
          {STATS.map((s) => (
            <Stat key={s.label} value={formatInteger(s.value)} label={s.label} note={s.note} />
          ))}
          {paying}
        </dl>
        <p className="text-[13px] text-muted-foreground">Spot on Jupiter · perps on Phoenix</p>
      </div>
      {featured}
    </section>
  );
}
