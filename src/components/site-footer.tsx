import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { connection } from "next/server";

import { RemoteLogo } from "@/components/remote-logo";
import { getCoinImageUrl } from "@/lib/coingecko";
import { formatInteger } from "@/lib/math";
import { EFFICIENT_HOLD_DAYS, STANDARD_HOLD_DAYS } from "@/lib/earn-view";

export async function SolanaLogo() {
  await connection();
  let src: string | null = null;
  try {
    src = await getCoinImageUrl("solana");
  } catch (error) {
    console.error("Solana logo unavailable:", error);
  }
  if (!src) return null;
  return <RemoteLogo src={src} size={18} className="block size-[18px]" />;
}

export function SiteFooter() {
  return (
    <footer className="flex flex-wrap justify-between gap-3 rounded-xl border bg-card px-4 py-3.5 text-[13px] text-muted-foreground shadow-sm">
      <p className="max-w-[680px] text-pretty">
        Rates are annualised on notional. Returns assume a {formatInteger(STANDARD_HOLD_DAYS)}-day hold for Standard hedges and{" "}
        {formatInteger(EFFICIENT_HOLD_DAYS)} days for Efficient ones, taker fees on both legs and the basis closing by exit.{" "}
        <Link
          href="/methodology"
          className="font-medium text-accent-foreground underline max-sm:flex max-sm:min-h-11 max-sm:w-fit max-sm:items-center"
        >
          Data &amp; methodology
        </Link>
      </p>
      <p className="flex items-center gap-1.5">
        <a
          href="https://www.coingecko.com/en/api?utm_source=fundflow&utm_medium=referral"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 underline hover:text-accent-foreground max-sm:min-h-11"
        >
          Data by
          <Image
            src="/coingecko-symbol-64.png"
            alt=""
            width={18}
            height={18}
            className="block size-[18px]"
          />
          CoinGecko API<span className="sr-only"> (opens in a new tab)</span>
        </a>
        <span aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1.5">
          <Suspense>
            <SolanaLogo />
          </Suspense>
          Built on Solana
        </span>
      </p>
    </footer>
  );
}
