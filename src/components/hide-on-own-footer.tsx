"use client";

import { usePathname } from "next/navigation";

/** Pages that end in their own compact footer instead of the site footer. */
const OWN_FOOTER = new Set(["/earn", "/scan"]);

/** Renders its children everywhere but the pages with their own footer. */
export function HideOnOwnFooter({ children }: { children: React.ReactNode }) {
  return OWN_FOOTER.has(usePathname()) ? null : children;
}
