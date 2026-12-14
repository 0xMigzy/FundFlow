import Image from "next/image";
import { Suspense } from "react";
import { ArrowRight } from "lucide-react";
import { cn } from "cn";

import { NavLink } from "@/components/nav-link";
import { SolanaLogo } from "@/components/site-footer";
import { buttonVariants } from "@/components/ui/button";
import { formatInteger } from "@/lib/math";
import { SUPPORTED_VENUE_IDS } from "@/lib/scan-routes";
import { VENUES } from "@/lib/venues";

/** Cash & carry and perp to perp. */
const STRATEGIES = 2;

const STATS = [
  { value: VENUES.length, label: "tracked venues", note: "Perp funding read from each venue or via CoinGecko" },
  { value: SUPPORTED_VENUE_IDS.length, label: "perp-to-perp hedge venues", note: "Phoenix, BULK, Pacifica and Backpack" },
  { value: STRATEGIES, label: "hedging strategies", note: "Cash & carry and perp to perp" },
] as const;

/** The landing hero: headline, one line, the way in, three platform facts; the featured market beside it. */
export function Hero({ featured }: { featured: React.ReactNode }) {
  return (
    <section aria-labelledby="hero-title" className="grid items-center gap-10 pt-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] max-sm:gap-8 max-sm:pt-2">
      <div className="flex flex-col items-start gap-6">
        <p className="inline-flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
          <span aria-hidden="true" className="h-px w-6 bg-gradient-to-r from-primary to-positive" />
          Funding arbitrage on Solana
        </p>
        <h1 id="hero-title" className="text-[44px] leading-[1.08] font-semibold tracking-[-0.03em] text-balance max-sm:text-[34px]">
          Capture funding. <span className="text-muted-foreground">Hedge your exposure.</span>
        </h1>
        <p className="max-w-[520px] text-lg text-pretty text-muted-foreground max-sm:text-base">
          Discover funding opportunities, open price-neutral hedges and track your earnings — all in one place.
        </p>
        <div className="flex flex-col items-start gap-2">
          <NavLink href="/scan?tab=carry" className={cn(buttonVariants(), "group h-11 gap-2 px-5 text-[15px]")}>
            Explore opportunities
            <ArrowRight aria-hidden="true" className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" />
          </NavLink>
          <p className="text-[13px] text-muted-foreground">No wallet required to explore.</p>
        </div>
        <dl className="grid w-full max-w-[560px] grid-cols-3 gap-px overflow-hidden rounded-lg border bg-border shadow-sm">
          {STATS.map((s) => (
            <div key={s.label} className="flex flex-col gap-0.5 bg-card px-4 py-3 max-sm:px-3" title={s.note}>
              <dt className="order-2 text-[13px] text-muted-foreground max-sm:text-xs">{s.label}</dt>
              <dd className="order-1 text-2xl font-semibold tabular-nums max-sm:text-xl">{formatInteger(s.value)}</dd>
            </div>
          ))}
        </dl>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">
          <span>Spot on Jupiter · perps on Phoenix</span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1.5">
            <Image src="/coingecko-symbol-64.png" alt="" width={16} height={16} className="size-4" />
            Data by CoinGecko
          </span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1.5">
            <Suspense>
              <SolanaLogo />
            </Suspense>
            Built on Solana
          </span>
        </p>
      </div>
      {featured}
    </section>
  );
}
