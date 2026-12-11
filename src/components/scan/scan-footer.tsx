import Image from "next/image";
import Link from "next/link";

/** Scan's compact footer: the rate basis, the example's assumption, methodology, attribution and the caveat. */
export function ScanFooter({ solanaLogo }: { solanaLogo: React.ReactNode }) {
  return (
    <footer className="flex flex-col gap-2 border-t pt-4 text-[13px] text-muted-foreground">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="flex flex-wrap items-center gap-x-2">
          <span>Funding rates normalised to 8 hours · Gross APR is per leg, annualised, before fees.</span>
          <span aria-hidden="true">·</span>
          <Link href="/methodology" className="font-medium text-accent-foreground underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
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
            <Image src="/coingecko-symbol-64.png" alt="" width={18} height={18} className="block size-[18px]" />
            CoinGecko API<span className="sr-only"> (opens in a new tab)</span>
          </a>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1.5">
            {solanaLogo}
            Built on Solana
          </span>
        </p>
      </div>
      <p>
        7-day examples assume $1,000 per leg held at today&apos;s spread, with both legs&apos; taker fees to open and close; they exclude slippage
        and borrowing costs. Funding rates change and returns are not guaranteed.
      </p>
    </footer>
  );
}
