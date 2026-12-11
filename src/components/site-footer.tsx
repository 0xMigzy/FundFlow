import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { connection } from "next/server";

import { RemoteLogo } from "@/components/remote-logo";
import { getCoinImageUrl } from "@/lib/coingecko";

/** A real FundFlow hedge on Solscan: both legs in one transaction. */
const EXAMPLE_TX_URL =
  "https://solscan.io/tx/2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U";

const LINK = "underline underline-offset-2 hover:text-foreground max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

export async function SolanaLogo() {
  await connection();
  let src: string | null = null;
  try {
    src = await getCoinImageUrl("solana");
  } catch (error) {
    console.error("Solana logo unavailable:", error);
  }
  if (!src) return null;
  return <RemoteLogo src={src} size={16} className="block size-4" />;
}

/** The one site footer: the risk in a line, where the data comes from, and the attributions. */
export function SiteFooter() {
  return (
    <footer className="border-t text-[13px] text-muted-foreground">
      <div className="mx-auto box-content flex max-w-[960px] flex-wrap items-center gap-x-3 gap-y-1 px-6 py-4 max-sm:gap-x-4 max-sm:px-4">
        <p className="text-foreground">Not risk-free: funding can flip.</p>
        <span aria-hidden="true" className="max-sm:hidden">·</span>
        <Link href="/methodology" className={LINK}>
          Data &amp; methodology
        </Link>
        <span aria-hidden="true" className="max-sm:hidden">·</span>
        <a href={EXAMPLE_TX_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
          View a real transaction <span aria-hidden="true">↗</span>
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
        <span aria-hidden="true" className="max-sm:hidden">·</span>
        <a
          href="https://www.coingecko.com/en/api?utm_source=fundflow&utm_medium=referral"
          target="_blank"
          rel="noopener noreferrer"
          className={`${LINK} inline-flex items-center gap-1.5`}
        >
          Data by
          <Image src="/coingecko-symbol-64.png" alt="" width={16} height={16} className="block size-4" />
          CoinGecko API<span className="sr-only"> (opens in a new tab)</span>
        </a>
        <span aria-hidden="true" className="max-sm:hidden">·</span>
        <span className="inline-flex items-center gap-1.5">
          <Suspense>
            <SolanaLogo />
          </Suspense>
          Built on Solana
        </span>
      </div>
    </footer>
  );
}
