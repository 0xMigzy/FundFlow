"use client";

import { useEffect, useState } from "react";

import type { EarnData } from "@/lib/earn-view";

export type JsonState<T> = { status: "idle" } | { status: "loading" } | { status: "error" } | { status: "ready"; data: T };

/**
 * GET `url` once per URL (null: nothing to fetch), parsed by `parse` (null = an unusable body).
 * A new URL drops the last answer; an aborted request never lands.
 */
export function useJson<T>(url: string | null, parse: (body: unknown) => T | null): JsonState<T> {
  const [loaded, setLoaded] = useState<{ url: string; state: JsonState<T> } | null>(null);

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(async (res) => {
        const data = res.ok ? parse(await res.json().catch(() => null)) : null;
        setLoaded({ url, state: data === null ? { status: "error" } : { status: "ready", data } });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ url, state: { status: "error" } });
      });
    return () => controller.abort();
    // `parse` is a module-level function at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  if (!url) return { status: "idle" };
  return loaded?.url === url ? loaded.state : { status: "loading" };
}

/** `value` once it has stayed the same for `ms`. */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const numOrNull = (v: unknown): v is number | null => v === null || typeof v === "number";

export type FundingHistory = {
  symbol: string;
  days: { date: string; apr: number | null }[];
  averageApr: number | null;
  positiveShare: number | null;
  daysWithData: number;
  from: string;
  to: string;
};

/** /api/funding-history's body, or null. */
export function parseFundingHistory(body: unknown): FundingHistory | null {
  if (!isObject(body) || !Array.isArray(body.days) || typeof body.daysWithData !== "number") return null;
  if (!numOrNull(body.averageApr) || !numOrNull(body.positiveShare) || typeof body.from !== "string" || typeof body.to !== "string") return null;
  if (!body.days.every((d) => isObject(d) && typeof d.date === "string" && numOrNull(d.apr))) return null;
  return body as FundingHistory;
}

export type SpotQuote = { priceImpactPct: number | null; tokensOut: string; decimals: number; quotedAt: number };

/** /api/quote's body, or null. */
export function parseQuote(body: unknown): SpotQuote | null {
  if (!isObject(body) || !numOrNull(body.priceImpactPct) || typeof body.tokensOut !== "string" || typeof body.decimals !== "number") return null;
  return body as SpotQuote;
}

/** /api/phoenix/collateral's idle margin (null: Phoenix doesn't report it); null for an unusable body. */
export function parseCollateral(body: unknown): { idleMarginUsd: number | null } | null {
  return isObject(body) && numOrNull(body.idleMarginUsd) ? { idleMarginUsd: body.idleMarginUsd } : null;
}

/** /api/earn's body (earn-view.ts EarnData), or null. */
export function parseEarnData(body: unknown): EarnData | null {
  if (!isObject(body) || typeof body.fetchedAt !== "number" || !Array.isArray(body.rows) || !isObject(body.freshness)) return null;
  return body as EarnData;
}
