"use client";

import { usePathname } from "next/navigation";

/** Renders its children everywhere but /earn, which has its own compact footer. */
export function HideOnEarn({ children }: { children: React.ReactNode }) {
  return usePathname() === "/earn" ? null : children;
}
