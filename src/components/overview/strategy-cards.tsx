import { ArrowLeftRight, ArrowRight, Layers, type LucideIcon } from "lucide-react";

import { NavLink } from "@/components/nav-link";
import { CASH_CARRY_MIN_APR } from "@/lib/earn-view";
import { formatInteger, formatPercent } from "@/lib/math";
import { DEFAULT_SCAN_FILTERS } from "@/lib/scan-routes";
import { VENUES } from "@/lib/venues";

type Strategy = { title: string; icon: LucideIcon; body: string; points: string[]; cta: string; href: string };

const STRATEGIES: Strategy[] = [
  {
    title: "Cash & carry",
    icon: Layers,
    body: "Buy spot on Jupiter and short perpetuals on Phoenix to capture funding while reducing directional price exposure.",
    points: [
      `Default minimum funding APR: ${formatPercent(CASH_CARRY_MIN_APR, { decimals: 0 })}`,
      "Watchlist",
      "Integrated hedge execution",
      "Portfolio tracking",
    ],
    cta: "Explore markets",
    href: "/scan?tab=carry",
  },
  {
    title: "Perp to perp",
    icon: ArrowLeftRight,
    body: "Compare perpetual funding rates across DEXs and CEXs to identify cross-exchange hedging opportunities.",
    points: [
      `Default minimum funding spread APR: ${formatPercent(DEFAULT_SCAN_FILTERS.minApr, { decimals: 0 })}`,
      `${formatInteger(VENUES.length)} tracked venues`,
      "View-only opportunities",
    ],
    cta: "Compare venues",
    href: "/scan?tab=perp",
  },
];

/** The two strategies, each opening its Scan tab. */
export function StrategyCards() {
  return (
    <section aria-labelledby="strategies-title" className="flex flex-col gap-4">
      <h2 id="strategies-title" className="text-lg font-semibold">
        Two ways to earn funding
      </h2>
      <ul className="grid gap-4 md:grid-cols-2">
        {STRATEGIES.map((s) => (
          <li key={s.title}>
            <NavLink
              href={s.href}
              className="group flex h-full flex-col gap-4 rounded-lg border bg-card p-6 transition-colors duration-200 hover:border-primary/60 hover:bg-primary/[0.03] max-sm:p-5"
            >
              <span className="flex items-center gap-3">
                <span aria-hidden="true" className="inline-flex size-9 items-center justify-center rounded-md bg-primary/10 text-primary-ink">
                  <s.icon className="size-[18px]" />
                </span>
                <span className="text-lg font-semibold">{s.title}</span>
              </span>
              <span className="text-pretty text-muted-foreground">{s.body}</span>
              <ul className="flex flex-col gap-1.5 text-sm">
                {s.points.map((p) => (
                  <li key={p} className="flex items-center gap-2">
                    <span aria-hidden="true" className="size-1 rounded-full bg-primary" />
                    {p}
                  </li>
                ))}
              </ul>
              <span className="mt-auto inline-flex items-center gap-1.5 pt-1 text-sm font-medium text-primary-ink">
                {s.cta}
                <ArrowRight aria-hidden="true" className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" />
              </span>
            </NavLink>
          </li>
        ))}
      </ul>
    </section>
  );
}
