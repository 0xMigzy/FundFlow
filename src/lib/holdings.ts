// "Hedge what you hold": which of a wallet's tokens Phoenix can hedge without
// buying anything, and what that hedge returns. Pure: /api/holdings loads the
// wallet (CoinGecko), Phoenix's live collateral registry and the Spot + perp rows.
import type { WalletBalance } from "@/lib/coingecko";
import { HEDGE_KIND_LABEL, type HedgeKind } from "@/lib/hedge-row";
import { heldHedgeCapitalUsd, heldHedgeReturnOnCapital, heldHedgeUsdcUsd, scaledUiAmount } from "@/lib/math";
import type { MarginAsset } from "@/lib/phoenix-collateral";
import { xstockCoinId, type SpotRow } from "@/lib/scanner-model";

/** A Token-2022 mint's scaled UI amount config (xStocks), read from the chain. */
export type UiScale = { multiplier: number; newMultiplier: number; newMultiplierEffectiveAt: number };

/** Holdings worth less than this aren't listed. */
export const MIN_HOLDING_USD = 1;
/** At most this many holdings are listed, hedgeable ones first. */
export const MAX_HOLDINGS = 20;
/** Native SOL as Jupiter, CoinGecko and the margin options name it. */
export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

export type HoldingHedge = {
  kind: HedgeKind;
  /** "Staked hedge · use as margin, short SOL-PERP". */
  text: string;
  /** The Spot + perp row of the Phoenix market shorted. */
  rowKey: string;
  /** "JitoSOL", "SOL"… or "USDC" (xStocks). */
  margin: string;
  /** USDC the hedge adds: the haircut top-up, or the whole value as margin for xStocks. */
  usdcUsd: number;
  capitalUsd: number;
  /** Yearly, on the capital, over the scanner's hold. */
  returnOnCapital: number | null;
  /** FundFlow can build this hedge now (feature flag and margin token switched on). */
  buildable: boolean;
};

export type Holding = {
  /** The mint /api/hedge's `hold` takes: wrapped SOL's for native SOL. */
  mint: string;
  symbol: string;
  name: string;
  image: string | null;
  amount: number;
  units: string;
  decimals: number;
  valueUsd: number;
  /** Reserves in the token's Solana pools, via CoinGecko. */
  exitLiquidityUsd: number | null;
  hedge: HoldingHedge | null;
  /** Why there's no hedge: "Not hedgeable on Phoenix", or the market that doesn't pay now. */
  reason: string | null;
};

export const NOT_HEDGEABLE = "Not hedgeable on Phoenix";

/** /api/holdings' answer: the holdings and the Spot + perp rows their hedges short (for the hedge dialog). */
export type HoldingsView = { holdings: Holding[]; rows: Record<string, SpotRow> };

/** What a hedge of held tokens reads from a Spot + perp row. */
export type HedgeableRow = Pick<SpotRow, "key" | "symbol" | "asset" | "hourlyRate" | "perpFeesBps" | "marginOptions">;

function hedgeFor(input: {
  balance: WalletBalance & { valueUsd: number };
  registry: readonly MarginAsset[];
  rows: readonly HedgeableRow[];
  xstocks: readonly { id: string; symbol: string }[];
  holdDays: number;
  xstockBuildable: boolean;
}): Pick<Holding, "hedge" | "reason"> {
  const { balance: b, rows } = input;
  const figures = (row: HedgeableRow, discountBps: number | null, stakingYield: number | null) => ({
    usdcUsd: heldHedgeUsdcUsd(b.valueUsd, discountBps),
    capitalUsd: heldHedgeCapitalUsd(b.valueUsd, discountBps),
    returnOnCapital: heldHedgeReturnOnCapital({
      holdingUsd: b.valueUsd,
      hourlyRate: row.hourlyRate,
      stakingYield,
      // Phoenix's taker fee twice and its spread: nothing is swapped.
      feesBps: row.perpFeesBps,
      discountBps,
      holdDays: input.holdDays,
    }),
  });

  // The registry entry the held token is: native SOL is the entry without a mint.
  const asset = input.registry.find(
    (a) => a.isActive && a.perpSymbol && (b.native ? a.mint === null && a.symbol === b.symbol : a.mint === b.mint)
  );
  if (asset) {
    const row = rows.find((r) => r.symbol === asset.perpSymbol);
    if (!row) return { hedge: null, reason: `${NOT_HEDGEABLE} right now: ${asset.perpSymbol}-PERP doesn't pay shorts` };
    const option = row.marginOptions.find((o) => o.margin === asset.symbol) ?? null;
    // Liquid staked SOL backs SOL-PERP without being SOL.
    const kind: HedgeKind = option?.kind ?? (asset.perpSymbol === "SOL" && asset.symbol !== "SOL" ? "staked" : "efficient");
    return {
      hedge: {
        kind,
        text: `${HEDGE_KIND_LABEL[kind]} · use as margin, short ${row.symbol}-PERP`,
        rowKey: row.key,
        margin: asset.symbol,
        ...figures(row, asset.discountBps, kind === "staked" ? (option?.stakingYield ?? null) : null),
        buildable: option?.buildable ?? false,
      },
      reason: null,
    };
  }

  if (b.coinId && input.xstocks.some((x) => x.id === b.coinId)) {
    const row = rows.find((r) => r.asset.kind === "rwa" && xstockCoinId(r.asset.symbol, input.xstocks) === b.coinId);
    if (!row) return { hedge: null, reason: `${NOT_HEDGEABLE} right now: no market for it pays shorts` };
    return {
      hedge: {
        kind: "standard",
        text: `${HEDGE_KIND_LABEL.standard} · keep your shares, short ${row.symbol}-PERP with USDC margin`,
        rowKey: row.key,
        margin: "USDC",
        ...figures(row, null, null),
        buildable: input.xstockBuildable,
      },
      reason: null,
    };
  }

  return { hedge: null, reason: NOT_HEDGEABLE };
}

/**
 * The wallet's holdings worth at least MIN_HOLDING_USD, each with the hedge
 * Phoenix offers on it: JitoSOL and hSOL as margin for SOL-PERP (staked),
 * SOL, cbBTC, wETH and wHYPE as margin for their own perp (efficient), xStocks
 * kept and shorted with USDC margin (standard). Hedgeable first, then by value.
 */
export function holdingsWithHedges(input: {
  balances: readonly WalletBalance[];
  /** Phoenix's live collateral registry. */
  registry: readonly MarginAsset[];
  /** Standard Spot + perp rows (they carry each perp's margin options). */
  rows: readonly HedgeableRow[];
  /** CoinGecko's xstocks-ecosystem category. */
  xstocks: readonly { id: string; symbol: string }[];
  images: Record<string, string>;
  holdDays: number;
  /** Hold hedges of xStocks can be built (the feature flag is on). */
  xstockBuildable: boolean;
  /**
   * Scaled UI amount configs per mint: CoinGecko's `balance` is the raw amount
   * (its price is per raw token, so `value_usd` is right), while an xStock
   * holder's shares are raw × the mint's multiplier.
   */
  scales: Record<string, UiScale>;
  nowSeconds: number;
}): Holding[] {
  const out: Holding[] = [];
  for (const b of input.balances) {
    if (b.valueUsd === null || b.valueUsd < MIN_HOLDING_USD) continue;
    const priced = { ...b, valueUsd: b.valueUsd };
    out.push({
      mint: b.native ? WRAPPED_SOL_MINT : b.mint,
      symbol: b.symbol,
      name: b.name,
      image: b.coinId ? (input.images[b.coinId] ?? null) : null,
      amount: input.scales[b.mint] ? scaledUiAmount(b.units, b.decimals, input.scales[b.mint], input.nowSeconds) : b.amount,
      units: b.units,
      decimals: b.decimals,
      valueUsd: b.valueUsd,
      exitLiquidityUsd: b.reserveUsd,
      ...hedgeFor({ ...input, balance: priced }),
    });
  }
  return out
    .sort((a, b) => Number(b.hedge !== null) - Number(a.hedge !== null) || b.valueUsd - a.valueUsd)
    .slice(0, MAX_HOLDINGS);
}
