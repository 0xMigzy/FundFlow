// The four pages in journey order (Overview → Scan → Earn → Portfolio) and
// which way a navigation between them slides: forward to a later page, back to
// an earlier one. Client-safe.

export const NAV_PAGES = [
  { href: "/", label: "Overview" },
  { href: "/scan", label: "Scan" },
  { href: "/earn", label: "Earn" },
  { href: "/portfolio", label: "Portfolio" },
] as const;

export type NavHref = (typeof NAV_PAGES)[number]["href"];

/** The journey page a path belongs to (its index in NAV_PAGES); -1 for pages outside the journey (methodology, dev). */
export function navIndex(pathname: string): number {
  const path = pathname.split(/[?#]/)[0];
  if (path === "/") return 0;
  return NAV_PAGES.findIndex((p) => p.href !== "/" && (path === p.href || path.startsWith(`${p.href}/`)));
}

export type NavTransition = "nav-forward" | "nav-back";

/**
 * The view-transition type for going from `fromPath` to `toHref`: forward to a
 * later journey page, back to an earlier one, none within a page or to and from
 * pages outside the journey (no slide there).
 */
export function navTransition(fromPath: string, toHref: string): NavTransition[] | undefined {
  const from = navIndex(fromPath);
  const to = navIndex(toHref);
  if (from < 0 || to < 0 || from === to) return undefined;
  return [to > from ? "nav-forward" : "nav-back"];
}
