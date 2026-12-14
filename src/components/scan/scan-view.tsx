"use client";

import { startTransition, useState, ViewTransition } from "react";

import { CarryPanel } from "@/components/scan/carry-panel";
import { parseScanTab, type ScanTab } from "@/components/scan/figures";
import { PerpPanel } from "@/components/scan/perp-panel";
import { PERP_SOURCES, ScanHeader } from "@/components/scan/scan-header";
import { Tabs, TabsContent, TabsIndicator, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { EarnData } from "@/lib/earn-view";
import type { ScanWire } from "@/lib/scan-routes";

const TABS: readonly { value: ScanTab; label: string }[] = [
  { value: "carry", label: "Cash & carry" },
  { value: "perp", label: "Perp to perp" },
];

/** The two tabs: roomy, the active one on a purple-tinted sliding pill. */
export function ScanTabsList() {
  return (
    <TabsList aria-label="Strategy" className="h-auto p-1 max-sm:w-full">
      {TABS.map((t) => (
        <TabsTrigger key={t.value} value={t.value} className="min-h-11 px-5 text-[15px] data-active:text-accent-foreground max-sm:flex-1 max-sm:px-3">
          {t.label}
        </TabsTrigger>
      ))}
      <TabsIndicator className="border-primary/40 bg-accent shadow-none" />
    </TabsList>
  );
}

/**
 * Scan: Cash & carry and Perp to perp, each with its own data, freshness,
 * filters and table. `?tab=` picks the tab on load (Cash & carry without
 * one, Perp to perp with only `?route=`); switching rewrites the URL in place
 * (no server round trip), so Back and reloads return to it, and crossfades the
 * panel. `?route=<marketKey>` opens that market's routes on Perp to perp.
 */
export function ScanView({
  initialScan,
  initialEarn,
  initialTab,
  initialRoute,
}: {
  initialScan: ScanWire | null;
  initialEarn: EarnData | null;
  initialTab: ScanTab | null;
  initialRoute: string | null;
}) {
  const [tab, setTab] = useState<ScanTab>(initialTab ?? (initialRoute ? "perp" : "carry"));
  // Cleared once Perp to perp has opened it, so coming back to the tab later doesn't reopen it.
  const [route, setRoute] = useState(initialRoute);

  const select = (value: unknown) => {
    const next = parseScanTab(value);
    if (!next || next === tab) return;
    startTransition(() => {
      setTab(next);
      const url = new URL(window.location.href);
      url.searchParams.set("tab", next);
      window.history.replaceState(window.history.state, "", url);
    });
  };

  return (
    <>
      <ScanHeader sources={tab === "perp" ? PERP_SOURCES : undefined} />
      <Tabs value={tab} onValueChange={select} className="gap-4">
        <ScanTabsList />
        <ViewTransition key={tab} enter="ff-swap" exit="ff-swap" default="none">
          <TabsContent value={tab}>
            {tab === "carry" ? <CarryPanel initial={initialEarn} /> : <PerpPanel initial={initialScan} focusKey={route} onFocused={() => setRoute(null)} />}
          </TabsContent>
        </ViewTransition>
      </Tabs>
    </>
  );
}
