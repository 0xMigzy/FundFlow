import { ViewTransition } from "react";

const SLIDE = { "nav-forward": "nav-forward", "nav-back": "nav-back", default: "none" } as const;

/**
 * A journey page's content: slides in from the right going forward (Overview →
 * Scan → Earn → Portfolio) and from the left going back, when the navigation
 * carries a nav-forward or nav-back type (src/lib/nav.ts navTransition). The
 * header stays put; browser Back and Forward swap instantly. CSS in globals.css.
 */
export function PageView({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <ViewTransition enter={SLIDE} exit={SLIDE} default="none">
      <div className={className ?? "mx-auto flex w-full max-w-[1200px] flex-col gap-5"}>{children}</div>
    </ViewTransition>
  );
}
