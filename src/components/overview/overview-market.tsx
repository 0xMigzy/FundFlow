import { connection } from "next/server";

import { HeroEmpty, HeroHedge } from "@/components/overview/hero-hedge";
import { HowItWorks } from "@/components/overview/how-it-works";
import { MarketDataUnavailable } from "@/components/overview/market-data-unavailable";
import { PickCards } from "@/components/overview/pick-cards";
import { Skeleton } from "@/components/ui/skeleton";
import { getOverviewData, type OverviewData } from "@/lib/overview";
import { solscanTransactionUrl } from "@/lib/hedge-flow";

/** A real hedge FundFlow opened on mainnet: the Jupiter buy and the Phoenix short in one transaction. */
const PROOF_OPEN_TX = "2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U";

async function loadOverview(): Promise<OverviewData | null> {
  await connection();
  try {
    return await getOverviewData();
  } catch (error) {
    console.error("Market data unavailable:", error);
    return null;
  }
}

export function ProofStrip() {
  return (
    <ul
      aria-label="Proof"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground [&>li+li]:before:mr-3 [&>li+li]:before:content-['·']"
    >
      <li>Live on Solana mainnet</li>
      <li>Both legs in one transaction</li>
      <li>Checked with CoinGecko data</li>
      <li>
        <a
          href={solscanTransactionUrl(PROOF_OPEN_TX)}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-foreground underline hover:text-accent-foreground max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
        >
          View a real transaction <span aria-hidden="true">↗</span>
          <span className="sr-only"> on Solscan (opens in a new tab)</span>
        </a>
      </li>
    </ul>
  );
}

/** The hero's live hedge, the proof strip, Earn's top three and How it works; the market-data notice when it fails. */
export async function OverviewMarket() {
  const data = await loadOverview();
  if (!data) {
    return (
      <>
        <ProofStrip />
        <MarketDataUnavailable />
        <HowItWorks row={null} figures={null} venueLogos={{}} />
      </>
    );
  }
  const best = data.top[0] ?? null;
  return (
    <>
      <div className="flex flex-col gap-3">{best ? <HeroHedge row={best} /> : <HeroEmpty />}</div>
      <ProofStrip />
      {data.top.length > 0 && <PickCards rows={data.top} />}
      <HowItWorks row={best} figures={data.how} venueLogos={data.logos} />
    </>
  );
}

export function OverviewMarketSkeleton() {
  return (
    <div aria-busy="true" className="contents">
      <span className="sr-only" role="status">
        Loading the best hedge…
      </span>
      <div aria-hidden="true" className="flex flex-col gap-3">
        <Skeleton className="h-7 w-72 max-w-full" />
        <Skeleton className="h-4 w-96 max-w-full" />
        <div className="flex gap-2.5">
          <Skeleton className="h-9 w-32" />
          <Skeleton className="h-9 w-32" />
        </div>
      </div>
      <ProofStrip />
      <div aria-hidden="true" className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-4">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-48 rounded-xl" />
        ))}
      </div>
      <HowItWorks row={null} figures={null} venueLogos={{}} />
    </div>
  );
}
