import { Suspense } from "react";
import Image from "next/image";
import { connection } from "next/server";

import { NavLink } from "@/components/nav-link";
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

/** Floating header bar: logo (to Overview), the main nav, the theme switch, the network and the wallet. It stays put while pages slide. */
export function SiteHeader() {
  return (
    <header style={{ viewTransitionName: "site-header" }} className="px-6 pt-4 max-sm:px-3 max-sm:pt-3">
      <div className="mx-auto flex max-w-[1248px] items-center gap-4 rounded-lg border bg-card px-3 shadow-sm py-2 max-sm:gap-2 max-sm:px-2 max-sm:py-1.5">
        <NavLink href="/" aria-label="FundFlow, go to Overview" className="flex min-h-11 min-w-0 shrink items-center px-1">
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
        </NavLink>
        <MainNav />
        <div className="flex-1" />
        <ThemeToggle />
        {/* Hidden below lg: on phones and tablets the logo, nav and wallet button already fill the bar. */}
        <span className="hidden text-xs whitespace-nowrap text-muted-foreground lg:inline">Solana mainnet</span>
        <Suspense fallback={<WalletButton prices={null} />}>
          <WalletWithPrices />
        </Suspense>
      </div>
    </header>
  );
}
