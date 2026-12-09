"use client";

import { cn } from "cn";

import { BenchmarkNote } from "@/components/benchmark-note";
import { RemoteLogo } from "@/components/remote-logo";
import { Tabs, TabsContent, TabsIndicator, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Benchmark } from "@/lib/benchmark";
import { formatPercent } from "@/lib/math";

export type CategoryTab = {
  name: string;
  averageApr: number | null;
  rows: { key: string; symbol: string; image: string; apr: number; benchmark: Benchmark | null; gapPoints: number | null }[];
};

export function CategoryTabs({ categories }: { categories: CategoryTab[] }) {
  return (
    <Tabs defaultValue={categories[0]?.name} className="gap-3">
      <TabsList aria-label="Coin type" className="w-full justify-start overflow-x-auto [scrollbar-width:none]">
        <TabsIndicator />
        {categories.map((c) => (
          <TabsTrigger key={c.name} value={c.name}>
            {c.name}
          </TabsTrigger>
        ))}
      </TabsList>
      {categories.map((c) => (
        <TabsContent key={c.name} value={c.name}>
          {c.averageApr === null ? (
            <p className="text-[13px] text-muted-foreground">
              No {c.name} coins have deep enough perps on Phoenix right now.
            </p>
          ) : (
            <>
              <p className="mb-1 text-[13px] text-muted-foreground">
                Average for {c.name}:{" "}
                <b className="font-mono font-semibold text-foreground">{formatPercent(c.averageApr)}</b> a year
              </p>
              <ul>
                {c.rows.map((row) => (
                  <li key={row.key} className="flex items-center gap-2.5 border-t py-2.5 first:border-t-0">
                    <RemoteLogo src={row.image} size={24} />
                    <div className="min-w-0">
                      <b className="font-semibold">{row.symbol}</b>
                      <BenchmarkNote benchmark={row.benchmark} gapPoints={row.gapPoints} />
                    </div>
                    <span
                      className={cn(
                        "ml-auto font-mono font-semibold",
                        row.apr >= 0 ? "text-positive" : "text-destructive"
                      )}
                    >
                      {formatPercent(row.apr, { signed: true })}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </TabsContent>
      ))}
    </Tabs>
  );
}
