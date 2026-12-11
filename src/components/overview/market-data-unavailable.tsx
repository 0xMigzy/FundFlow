"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";

/** Shown in the best-hedge box when CoinGecko's market data fails. */
export function MarketDataUnavailable() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <>
      <p className="text-lg text-pretty">
        Market data is unavailable right now. FundFlow couldn&apos;t reach CoinGecko; rates show again as soon as it answers.
      </p>
      <Button
        variant="outline"
        className="max-sm:min-h-11"
        disabled={pending}
        onClick={() => startTransition(() => router.refresh())}
      >
        {pending ? "Trying again…" : "Try again"}
      </Button>
    </>
  );
}
