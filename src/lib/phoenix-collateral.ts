// Phoenix's spot collateral registry (GET https://perp-api.phoenix.trade/v1/collateral/assets):
// which tokens can be margin, their haircut, caps, oracle and whether they're
// active. Read live on every efficient hedge, never hardcoded.
// https://docs.phoenix.trade/api/exchange/get-collateral-assets.md
import { z } from "zod";

const COLLATERAL_URL = "https://perp-api.phoenix.trade/v1/collateral/assets";

/** The perp each margin token hedges: the registry maps SOL, cbBTC, wETH and wHYPE; liquid staked SOL has no perp of its own. */
const LST_PERP: Record<string, string> = { JitoSOL: "SOL", hSOL: "SOL" };

const units = z.union([z.string(), z.number()]).transform((v) => BigInt(v));
const spotSchema = z.object({
  mint: z.string().optional(),
  isActive: z.boolean(),
  perpMarketSymbol: z.string().optional(),
  maxPerTraderBalance: units,
  maxGlobalBalance: units,
  currGlobalBalance: units,
  minMarginDiscountBps: z.number(),
  maxMarginDiscountBps: z.number(),
  oraclePrice: z
    .object({
      ticks: units,
      tickSize: units,
      baseLotDecimals: z.number(),
      lastUpdateSlot: units,
      staleThresholdSlots: units,
    })
    .optional(),
});
const registrySchema = z.object({
  slot: units,
  assets: z.array(z.object({ symbol: z.string(), decimals: z.number(), spot: spotSchema.optional() })),
});

export type MarginAsset = {
  symbol: string;
  /** SPL mint; null for native SOL. */
  mint: string | null;
  decimals: number;
  isActive: boolean;
  /** The perp this token hedges ("SOL" for JitoSOL and hSOL). */
  perpSymbol: string | null;
  /** Haircut on the token's value as margin, in bps (the curve's top end, the conservative one). */
  discountBps: number;
  maxPerTraderUnits: bigint;
  maxGlobalUnits: bigint;
  currGlobalUnits: bigint;
  /** Standalone oracle (LSTs): USD per token, and whether it's past its stale threshold at the registry's slot. */
  oracle: { priceUsd: number; stale: boolean } | null;
};

/** Every spot margin token in the registry. */
export function parseCollateralAssets(json: unknown): MarginAsset[] {
  const { slot, assets } = registrySchema.parse(json);
  return assets.flatMap((a) => {
    if (!a.spot) return [];
    const s = a.spot;
    const o = s.oraclePrice;
    return [
      {
        symbol: a.symbol,
        mint: s.mint ?? null,
        decimals: a.decimals,
        isActive: s.isActive,
        perpSymbol: s.perpMarketSymbol ?? LST_PERP[a.symbol] ?? null,
        discountBps: Math.max(s.minMarginDiscountBps, s.maxMarginDiscountBps),
        maxPerTraderUnits: s.maxPerTraderBalance,
        maxGlobalUnits: s.maxGlobalBalance,
        currGlobalUnits: s.currGlobalBalance,
        // ticks × tickSize quote lots (1e-6 USDC) per base lot of 10^(decimals − baseLotDecimals) native units.
        oracle: o
          ? {
              priceUsd: (Number(o.ticks * o.tickSize) / 1e6) * 10 ** (o.baseLotDecimals),
              stale: slot - o.lastUpdateSlot > o.staleThresholdSlots,
            }
          : null,
      },
    ];
  });
}

export async function fetchCollateralAssets(): Promise<MarginAsset[]> {
  const res = await fetch(COLLATERAL_URL, { signal: AbortSignal.timeout(8_000), cache: "no-store" });
  if (!res.ok) throw new Error(`Phoenix collateral assets returned ${res.status}`);
  return parseCollateralAssets(await res.json());
}
