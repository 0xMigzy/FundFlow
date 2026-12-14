import { ChartLine, Search, ShieldCheck, SlidersHorizontal, type LucideIcon } from "lucide-react";

const STEPS: { icon: LucideIcon; title: string; body: string }[] = [
  { icon: Search, title: "Find a funding opportunity", body: "Scan Phoenix markets for cash & carry, or compare perp funding across venues." },
  { icon: SlidersHorizontal, title: "Configure your hedge", body: "Pick a size and leverage on Earn and see capital, fees and a 7-day example." },
  { icon: ShieldCheck, title: "Validate and execute", body: "Fresh CoinGecko and execution checks run before you review and sign." },
  { icon: ChartLine, title: "Track and manage your earnings", body: "Follow funding, PnL and return on capital in Portfolio, and share it." },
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
            <span className="flex items-center justify-between">
              <s.icon aria-hidden="true" className="size-5 text-primary-ink" />
              <span aria-hidden="true" className="text-xs font-medium text-muted-foreground tabular-nums">
                0{i + 1}
              </span>
            </span>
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
