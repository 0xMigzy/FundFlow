"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { CloudOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

export function MarketDataUnavailable() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Empty className="rounded-xl border bg-card shadow-sm">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CloudOff aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>Market data is unavailable</EmptyTitle>
        <EmptyDescription>
          FundFlow couldn&apos;t reach CoinGecko. Rates show again as soon as it answers.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" disabled={pending} onClick={() => startTransition(() => router.refresh())}>
          {pending ? "Trying again…" : "Try again"}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
