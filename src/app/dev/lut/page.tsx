import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { LutBuilder } from "@/components/dev/lut-builder";
import { PageHeading } from "@/components/page-heading";

const hidden = () => process.env.NODE_ENV === "production";

export function generateMetadata(): Metadata {
  if (hidden()) notFound();
  return { title: "Phoenix lookup table", robots: { index: false, follow: false } };
}

/** Development only: build FundFlow's Phoenix lookup table and sign it in your own wallet. */
export default function DevLutPage() {
  if (hidden()) notFound();
  return (
    <section aria-labelledby="lut-title" className="flex max-w-[720px] flex-col gap-4">
      <div>
        <PageHeading id="lut-title">Phoenix lookup table</PageHeading>
        <p className="mt-1.5 text-muted-foreground">
          Earn&apos;s Phoenix steps use a lookup table holding Phoenix&apos;s accounts to fit Solana&apos;s limits. Build the
          transactions here and sign them in your own wallet, which pays for and owns the table. Development only.
        </p>
      </div>
      <LutBuilder configured={process.env.NEXT_PUBLIC_PHOENIX_LUT?.trim() || null} />
    </section>
  );
}
