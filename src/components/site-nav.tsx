"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef } from "react";
import {
  ArrowRightLeft,
  Bell,
  ChartLine,
  Compass,
  Settings,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { cn } from "cn";

import { buttonVariants } from "@/components/ui/button";

const TABS: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/", label: "Discover", icon: Compass },
  { href: "/spot-perp", label: "Spot + perp", icon: ArrowRightLeft },
  { href: "/perp-perp", label: "Perp + perp", icon: ChartLine },
  { href: "/portfolio", label: "Portfolio", icon: Wallet },
  { href: "/alerts", label: "Alerts", icon: Bell },
];

/**
 * Segmented main navigation. From 640px up it sits in the header with a sliding
 * indicator; below that it is a fixed bottom bar with icons.
 */
export function MainNav() {
  const pathname = usePathname();
  const navRef = useRef<HTMLElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const lastBoxRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);

  // Before the indicator is measured, the current tab draws its own pill so the
  // server HTML is already correct. Once measured, the indicator takes over and
  // slides with transform only (FLIP): size is set at once, then the box animates
  // from where the previous tab was.
  useLayoutEffect(() => {
    const nav = navRef.current;
    const indicator = indicatorRef.current;
    if (!nav || !indicator) return;

    const place = (animate: boolean) => {
      const current = nav.querySelector<HTMLElement>('[aria-current="page"]');
      if (!current) {
        indicator.style.opacity = "0";
        lastBoxRef.current = null;
        return;
      }
      const next = {
        x: current.offsetLeft,
        y: current.offsetTop,
        w: current.offsetWidth,
        h: current.offsetHeight,
      };
      const prev = lastBoxRef.current;
      const to = `translate(${next.x}px, ${next.y}px)`;
      indicator.style.transition = "none";
      indicator.style.width = `${next.w}px`;
      indicator.style.height = `${next.h}px`;
      if (animate && prev) {
        indicator.style.transform = `translate(${prev.x}px, ${prev.y}px) scale(${prev.w / next.w}, ${prev.h / next.h})`;
        void indicator.offsetWidth;
        indicator.style.transition = "";
        indicator.style.transform = to;
      } else {
        indicator.style.transform = to;
        void indicator.offsetWidth;
        indicator.style.transition = "";
      }
      indicator.style.opacity = "1";
      lastBoxRef.current = next;
      nav.setAttribute("data-ready", "");
    };

    place(true);
    // Re-place without animating when the bar's size changes (fonts, viewport).
    // ResizeObserver also fires once on observe; skip that so the slide survives.
    let observed = false;
    const observer = new ResizeObserver(() => {
      if (observed) place(false);
      observed = true;
    });
    observer.observe(nav);
    return () => observer.disconnect();
  }, [pathname]);

  return (
    <nav
      ref={navRef}
      aria-label="Main"
      className="group/seg relative flex flex-wrap gap-0.5 rounded-lg bg-muted p-[3px] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-40 max-sm:grid max-sm:grid-cols-5 max-sm:gap-0 max-sm:rounded-none max-sm:border-t max-sm:bg-card max-sm:pt-1 max-sm:pr-[max(4px,env(safe-area-inset-right))] max-sm:pb-[calc(4px+env(safe-area-inset-bottom))] max-sm:pl-[max(4px,env(safe-area-inset-left))] max-sm:shadow-[0_-4px_16px_rgb(0_0_0/0.08)]"
    >
      <span
        ref={indicatorRef}
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 size-0 origin-top-left rounded-md bg-card opacity-0 shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.2,0.8,0.2,1)] max-sm:hidden"
      />
      {TABS.map(({ href, label, icon: Icon }) => {
        const current = pathname === href;
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? "page" : undefined}
            className={cn(
              buttonVariants({ variant: "segment", size: "segment" }),
              "relative z-10",
              "sm:aria-[current=page]:not-group-data-ready/seg:bg-card sm:aria-[current=page]:not-group-data-ready/seg:shadow-sm",
              "max-sm:min-h-[52px] max-sm:flex-col max-sm:gap-[3px] max-sm:px-0.5 max-sm:py-1 max-sm:text-center max-sm:text-[11px] max-sm:leading-[1.15] max-sm:whitespace-normal max-sm:aria-[current=page]:bg-muted"
            )}
          >
            <Icon aria-hidden="true" className="size-5 sm:hidden" />
            <span>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** Header Venues button; an icon only below 640px. */
export function VenuesLink() {
  const current = usePathname() === "/venues";
  return (
    <Link
      href="/venues"
      aria-current={current ? "page" : undefined}
      className={cn(
        buttonVariants({ variant: "outline" }),
        "px-3 max-sm:w-11 max-sm:flex-none max-sm:p-0 max-sm:has-data-[icon=inline-start]:pl-0"
      )}
    >
      <Settings data-icon="inline-start" aria-hidden="true" />
      <span className="max-sm:sr-only">Venues</span>
    </Link>
  );
}
