import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { connection } from "next/server";

import { LiveDot } from "@/components/live-dot";
import { MainNav } from "@/components/site-nav";
import { ThemeToggle } from "@/components/theme-toggle";
import { UpdatedAgo } from "@/components/updated-ago";
import { WalletButton, type WalletPrices } from "@/components/wallet/wallet-button";
import { getOtherPerpTickers, getSolanaPerpTickers, getUsdPrices } from "@/lib/coingecko";
import { formatInteger } from "@/lib/math";
import { VENUES } from "@/lib/venues";

/** Venue count and data age; dashes while loading or when CoinGecko is unavailable. */
function DataStatus({ venuesLive, fetchedAt }: { venuesLive: number | null; fetchedAt: number | null }) {
  const live = venuesLive !== null && fetchedAt !== null;
  return (
    <p className="flex items-center gap-2 text-[13px] text-muted-foreground max-sm:hidden">
      <LiveDot live={live} />
      <span>
        <span className="sr-only">Data status: </span>
        <b className="font-medium text-foreground">{venuesLive === null ? "—" : formatInteger(venuesLive)}</b>{" "}
        venues live · updated {fetchedAt === null ? "—" : <UpdatedAgo fetchedAt={fetchedAt} />}
      </span>
    </p>
  );
}

async function LiveDataStatus() {
  await connection();
  let status: { venuesLive: number; fetchedAt: number } | null = null;
  try {
    const [{ tickers, fetchedAt }, other] = await Promise.all([
      getSolanaPerpTickers(),
      // Without the other venues, the Solana ones still count.
      getOtherPerpTickers().catch(() => ({ tickers: [] })),
    ]);
    const live = new Set([...tickers, ...other.tickers].map((t) => t.venueId));
    status = { venuesLive: VENUES.filter((v) => live.has(v.id)).length, fetchedAt };
  } catch {
    // CoinGecko unavailable: keep the dashes.
  }
  return <DataStatus venuesLive={status?.venuesLive ?? null} fetchedAt={status?.fetchedAt ?? null} />;
}

/** The wallet button with SOL and USDC prices from CoinGecko, for valuing balances. */
async function WalletWithPrices() {
  await connection();
  let prices: WalletPrices = null;
  try {
    const usd = await getUsdPrices(["solana", "usd-coin"]);
    prices = { sol: usd.solana ?? null, usdc: usd["usd-coin"] ?? null };
  } catch {
    // CoinGecko unavailable: balances show without dollar values.
  }
  return <WalletButton prices={prices} />;
}

export function SiteHeader() {
  return (
    <header className="border-b bg-card">
      <div className="mx-auto flex max-w-[1328px] flex-wrap items-center gap-x-4 gap-y-3 px-6 py-3 max-sm:flex-nowrap max-sm:gap-2 max-sm:px-4 max-sm:py-2.5">
        <Link
          href="/"
          aria-label="FundFlow · Earn on SOL without betting on price"
          className="flex min-w-0 items-center max-sm:min-h-11 max-sm:flex-[0_1_auto]"
        >
          <Image
            src="/fundflow-logo-light.png"
            alt="FundFlow"
            width={182}
            height={22}
            priority
            className="h-[22px] w-auto dark:hidden max-sm:h-auto max-sm:max-h-5 max-sm:max-w-full"
          />
          <Image
            src="/fundflow-logo-dark.png"
            alt="FundFlow"
            width={182}
            height={22}
            priority
            className="hidden h-[22px] w-auto dark:block max-sm:h-auto max-sm:max-h-5 max-sm:max-w-full"
          />
        </Link>
        <MainNav />
        <div className="flex-1" />
        <Suspense fallback={<DataStatus venuesLive={null} fetchedAt={null} />}>
          <LiveDataStatus />
        </Suspense>
        <ThemeToggle />
        <Suspense fallback={<WalletButton prices={null} />}>
          <WalletWithPrices />
        </Suspense>
      </div>
    </header>
  );
}
