"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChartPie, Coins, ScanSearch, type LucideIcon } from "lucide-react";
import { cn } from "cn";

const TABS: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/earn", label: "Earn", icon: Coins },
  { href: "/scan", label: "Scan", icon: ScanSearch },
  { href: "/portfolio", label: "Portfolio", icon: ChartPie },
];

/**
 * Main navigation: icon pills in the header from 640px up; below that a fixed
 * bottom bar with the icon over the label. The current page gets a grey fill.
 */
export function MainNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Main"
      className="flex gap-1 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-40 max-sm:grid max-sm:grid-cols-3 max-sm:border-t max-sm:bg-background max-sm:pt-1 max-sm:pr-[max(4px,env(safe-area-inset-right))] max-sm:pb-[calc(4px+env(safe-area-inset-bottom))] max-sm:pl-[max(4px,env(safe-area-inset-left))]"
    >
      {TABS.map(({ href, label, icon: Icon }) => {
        const current = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? "page" : undefined}
            className={cn(
              "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              "aria-[current=page]:bg-muted aria-[current=page]:text-foreground",
              "max-sm:min-h-12 max-sm:flex-col max-sm:gap-0.5 max-sm:text-xs"
            )}
          >
            <Icon aria-hidden="true" className="size-4 max-sm:size-5" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
