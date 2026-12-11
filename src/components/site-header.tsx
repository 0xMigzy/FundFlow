import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { connection } from "next/server";

import { MainNav } from "@/components/site-nav";
import { ThemeToggle } from "@/components/theme-toggle";
import { WalletButton, type WalletPrices } from "@/components/wallet/wallet-button";
import { getUsdPrices } from "@/lib/coingecko";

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

/** Floating header bar: logo (to Earn), the main nav, the theme switch and the wallet. */
export function SiteHeader() {
  return (
    <header className="px-6 pt-4 max-sm:px-3 max-sm:pt-3">
      <div className="mx-auto flex max-w-[1248px] items-center gap-4 rounded-lg border bg-background px-3 py-2 max-sm:gap-2 max-sm:px-2 max-sm:py-1.5">
        <Link href="/earn" aria-label="FundFlow, go to Earn" className="flex min-h-11 min-w-0 shrink items-center px-1">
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
        <ThemeToggle />
        <Suspense fallback={<WalletButton prices={null} />}>
          <WalletWithPrices />
        </Suspense>
      </div>
    </header>
  );
}
