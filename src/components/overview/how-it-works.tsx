import { ChartLine, Search, ShieldCheck, SlidersHorizontal, type LucideIcon } from "lucide-react";

const STEPS: { icon: LucideIcon; title: string; body: string }[] = [
  { icon: Search, title: "Find a market", body: "Scan Phoenix markets for cash & carry, or compare perp funding across venues." },
  { icon: SlidersHorizontal, title: "Set up the hedge", body: "On Earn, pick a size and leverage to see capital, fees and a 7-day example." },
  { icon: ShieldCheck, title: "Review and sign", body: "FundFlow checks the CoinGecko data and the trade again before you sign." },
  { icon: ChartLine, title: "Track earnings", body: "Follow funding, PnL and return on capital in Portfolio, and share them." },
];

/** Four steps from discovery to tracking. */
export function HowItWorks() {
  return (
    <section aria-labelledby="how-title" className="flex flex-col gap-4">
      <h2 id="how-title" className="text-lg font-semibold">
        How it works
      </h2>
      <ol className="grid gap-px overflow-hidden rounded-lg border bg-border shadow-sm sm:grid-cols-2 lg:grid-cols-4">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex flex-col gap-2 bg-card p-5">
            <s.icon aria-hidden="true" className="size-[18px] text-muted-foreground" />
            <span className="font-semibold">
              <span className="sr-only">Step {i + 1}: </span>
              {s.title}
            </span>
            <span className="text-sm text-pretty text-muted-foreground">{s.body}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
