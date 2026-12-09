import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { connection } from "next/server";

import { LiveDot } from "@/components/live-dot";
import { MainNav } from "@/components/site-nav";
import { ThemeToggle } from "@/components/theme-toggle";
import { UpdatedAgo } from "@/components/updated-ago";
import { WalletButton, type WalletPrices } from "@/components/wallet/wallet-button";
import { getPhoenixPerpTickers, getUsdPrices } from "@/lib/coingecko";

/** "Phoenix live" and the data age; a dash while loading, "Phoenix unavailable" when CoinGecko has no Phoenix markets. */
function DataStatus({ live, fetchedAt }: { live: boolean | null; fetchedAt: number | null }) {
  return (
    <p className="flex items-center gap-2 text-[13px] text-muted-foreground max-sm:hidden">
      <LiveDot live={live === true} />
      <span>
        <span className="sr-only">Data status: </span>
        <b className="font-medium text-foreground">Phoenix</b> {live === null ? "—" : live ? "live" : "unavailable"} ·
        updated {fetchedAt === null ? "—" : <UpdatedAgo fetchedAt={fetchedAt} />}
      </span>
    </p>
  );
}

async function LiveDataStatus() {
  await connection();
  const status = await getPhoenixPerpTickers().then(
    ({ tickers, fetchedAt }) => ({ live: tickers.length > 0, fetchedAt }),
    // CoinGecko unavailable: no age to show.
    () => ({ live: false, fetchedAt: null })
  );
  return <DataStatus live={status.live} fetchedAt={status.fetchedAt} />;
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
        <Suspense fallback={<DataStatus live={null} fetchedAt={null} />}>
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
