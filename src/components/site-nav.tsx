"use client";

import { usePathname } from "next/navigation";
import { ChartPie, Coins, Home, ScanSearch, type LucideIcon } from "lucide-react";
import { cn } from "cn";

import { NavLink } from "@/components/nav-link";
import { NAV_PAGES, navIndex, type NavHref } from "@/lib/nav";

const ICON: Record<NavHref, LucideIcon> = { "/": Home, "/scan": ScanSearch, "/earn": Coins, "/portfolio": ChartPie };

/**
 * Main navigation, in journey order: pills in the header from 640px up; below
 * that a fixed bottom bar with the icon over the label. The current page gets a
 * purple tint; links slide forward or back between pages.
 */
export function MainNav() {
  const current = navIndex(usePathname());

  return (
    <nav
      aria-label="Main"
      style={{ viewTransitionName: "main-nav" }}
      className="flex gap-1 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-40 max-sm:grid max-sm:grid-cols-4 max-sm:border-t max-sm:bg-background max-sm:pt-1 max-sm:pr-[max(4px,env(safe-area-inset-right))] max-sm:pb-[calc(4px+env(safe-area-inset-bottom))] max-sm:pl-[max(4px,env(safe-area-inset-left))]"
    >
      {NAV_PAGES.map(({ href, label }, i) => {
        const Icon = ICON[href];
        return (
          <NavLink
            key={href}
            href={href}
            aria-current={current === i ? "page" : undefined}
            className={cn(
              "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors duration-200 hover:bg-muted/60 hover:text-foreground",
              "aria-[current=page]:bg-primary/10 aria-[current=page]:text-foreground",
              "max-sm:min-h-12 max-sm:flex-col max-sm:gap-0.5 max-sm:px-1 max-sm:text-xs"
            )}
          >
            <Icon aria-hidden="true" className="size-4 max-sm:size-5 [[aria-current=page]>&]:text-primary-ink" />
            {label}
          </NavLink>
        );
      })}
    </nav>
  );
}
