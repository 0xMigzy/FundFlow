import { Suspense } from "react";

import { OverviewMarket, OverviewMarketSkeleton } from "@/components/overview/overview-market";
import { PageHeading } from "@/components/page-heading";
import { RiskLine } from "@/components/risk-line";

export default function OverviewPage() {
  return (
    <section aria-labelledby="overview-title" className="flex flex-col gap-5">
      <PageHeading id="overview-title">Passive income on Solana, without betting on price.</PageHeading>
      <Suspense fallback={<OverviewMarketSkeleton />}>
        <OverviewMarket />
      </Suspense>
      <RiskLine />
      <p className="text-xs text-muted-foreground">
        Data by{" "}
        <a
          href="https://www.coingecko.com/en/api?utm_source=fundflow&utm_medium=referral"
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-accent-foreground max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
        >
          CoinGecko API<span className="sr-only"> (opens in a new tab)</span>
        </a>{" "}
        · Built on Solana · Jupiter · Phoenix
      </p>
    </section>
  );
}
