"use client";

import { useState } from "react";

type Order<T> = { signature: string; source: readonly T[]; shown: readonly T[] };

/**
 * `ranked` as shown: a fresh ranking whenever `signature` (the user's sort,
 * filters, venues and manual refreshes) changes; a background refresh with the
 * same signature keeps the rows where they were (`reorder`: kept rows in
 * place, new ones at the end), so polling never reshuffles the table.
 * `keyOf` and `reorder` must be module-level functions.
 */
export function useStableOrder<T>(
  ranked: readonly T[],
  signature: string,
  keyOf: (row: T) => string,
  reorder: (previousKeys: readonly string[], rows: readonly T[]) => T[]
): readonly T[] {
  const [order, setOrder] = useState<Order<T> | null>(null);
  if (order && order.signature === signature && order.source === ranked) return order.shown;
  const shown = order && order.signature === signature ? reorder(order.shown.map(keyOf), ranked) : ranked;
  // Storing what was shown during render: React re-renders at once with it (no effect, no flicker).
  setOrder({ signature, source: ranked, shown });
  return shown;
}
