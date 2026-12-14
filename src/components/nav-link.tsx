"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { navTransition } from "@/lib/nav";

/**
 * A Link between journey pages that slides the right way: forward to a later
 * page (Overview → Scan → Earn → Portfolio), back to an earlier one.
 */
export function NavLink({ href, ...props }: Omit<React.ComponentProps<typeof Link>, "href" | "transitionTypes"> & { href: string }) {
  const pathname = usePathname();
  return <Link href={href} transitionTypes={navTransition(pathname, href)} {...props} />;
}
