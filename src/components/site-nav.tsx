"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";

const TABS: { href: string; label: string }[] = [
  { href: "/earn", label: "Earn" },
  { href: "/scan", label: "Scan" },
  { href: "/portfolio", label: "Portfolio" },
];

/**
 * Main navigation (the logo links home). From 640px up it sits in the header;
 * below that it is a fixed bottom bar. The current page gets a grey fill.
 */
export function MainNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Main"
      className="flex gap-1 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-40 max-sm:grid max-sm:grid-cols-3 max-sm:gap-1 max-sm:border-t max-sm:bg-background max-sm:pt-1 max-sm:pr-[max(4px,env(safe-area-inset-right))] max-sm:pb-[calc(4px+env(safe-area-inset-bottom))] max-sm:pl-[max(4px,env(safe-area-inset-left))]"
    >
      {TABS.map(({ href, label }) => {
        const current = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? "page" : undefined}
            className={cn(
              "inline-flex min-h-9 items-center justify-center rounded-md px-3 text-sm font-medium text-muted-foreground hover:text-foreground",
              "aria-[current=page]:bg-muted aria-[current=page]:text-foreground",
              "max-sm:min-h-12"
            )}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
