// Closing a one-click hedge in one v0 transaction: sell the spot leg back to
// USDC on Jupiter, buy the Phoenix short back with a reduce-only market order
// that must fill completely within 1% of the mark, and withdraw the hedge's
// margin and result. An efficient hedge's spot is Phoenix margin: buy back,
// withdraw the margin token from Phoenix, sell it on Jupiter, withdraw the
// USDC top-up and result. A hedge of tokens the wallet held sells nothing:
// the tokens stay in the wallet or come back to it. Same checks as opening
// (src/lib/hedge.ts): it fits, it's funded, its simulation passes; otherwise
// nothing is signed.
import type { Address, Instruction } from "@solana/kit";

import {
  buildAtomic,
  buildDirect,
  fail,
  QUOTE_TTL_MS,
  SOL_DECIMALS,
  unitsShort,
  type CheckedBuild,
  type DirectDeps,
  type HedgeDeps,
  type HedgeFailure,
} from "@/lib/hedge";
import type { HedgeMargin } from "@/lib/efficient-hedge-config";
import type { HedgeOpen, HedgeOrigin } from "@/lib/hedge-records";
import { HEDGE_SLIPPAGE_BPS, type JupiterBuild, type Leg } from "@/lib/hedge-tx";
import { buyPriceLimitUsd, closeWithdrawUsd, sumTokenUnits, usdToUnits } from "@/lib/math";
import type { MarginAsset } from "@/lib/phoenix-collateral";
import { USDC_MINT } from "@/lib/wallet";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_DECIMALS = 6;

export type CloseDeps = Pick<HedgeDeps, "lookupTable" | "jupiterBuild" | "missingAccounts" | "simulate" | "now"> &
  DirectDeps & {
  openHedges(wallet: Address, symbol: string): Promise<HedgeOpen[]>;
  /** The wallet's Phoenix short on this market (cross margin): size in base units, entry, funding received so far. */
  position(wallet: Address, symbol: string): Promise<{ size: number; entryUsd: number; fundingUsd: number } | null>;
  market(symbol: string): Promise<{ markPriceUsd: number; lotDecimals: number; takerFeeRate: number }>;
  /** SOL in lamports, and the spot token held (native SOL counts lamports). */
  balances(wallet: Address, mint: string): Promise<{ lamports: number; spotUnits: bigint }>;
  phoenixCloseInstructions(input: {
    authority: Address;
    symbol: string;
    baseUnits: string;
    priceLimitUsd: number;
    withdrawUnits: bigint;
  }): Promise<Instruction[]>;
  /** Phoenix's spot collateral registry, live (efficient hedges). */
  collateralAssets(): Promise<MarginAsset[]>;
  /** The wallet's balance of a margin token on Phoenix, raw units (efficient hedges). */
  traderCollateral(wallet: Address, symbol: string): Promise<{ units: bigint }>;
  /** Buy back and withdraw the margin token (`before` the swap), withdraw USDC (`after`). */
  phoenixEfficientCloseInstructions(input: {
    authority: Address;
    symbol: string;
    baseUnits: string;
    priceLimitUsd: number;
    /** null: native SOL. */
    mint: string | null;
    marginUnits: bigint;
    withdrawUnits: bigint;
  }): Promise<{ before: Instruction[]; after: Instruction[] }>;
};

export type CloseQuote = {
  symbol: string;
  /** "usdc" for a standard hedge; the margin token's symbol for an efficient one, whose spot leg is that token withdrawn from Phoenix. */
  margin: HedgeMargin;
  /** "held": the tokens stay or go back to the wallet unsold (`spot.unitsIn` of them, `usdcOut` "0"). */
  origin: HedgeOrigin;
  spot: { unitsIn: string; decimals: number; usdcOut: string; minUsdcOut: string };
  short: { baseUnits: string; markPriceUsd: number; priceLimitUsd: number };
  withdrawUnits: string;
  /**
   * Phoenix's withdrawal fees this close pays out of the USDC margin. 0: it
   * withdraws with WithdrawFunds and WithdrawSpot, which Phoenix charges no
   * fee on; its 0.50 USDC fee comes with the *WithFee instructions the Phoenix
   * app sends (simulated side by side, 10 Dec 2026).
   */
  withdrawalFeeUsd: number;
  networkFeeLamports: number;
  computeUnitLimit: number;
  bytes: number;
  accounts: number;
};

export type HedgeCloseBuild =
  | { ok: true; transaction: string; legs: Leg[]; lastValidBlockHeight: string; expiresAt: number; quote: CloseQuote }
  | HedgeFailure;

export async function buildHedgeClose(req: { wallet: Address; symbol: string }, deps: CloseDeps): Promise<HedgeCloseBuild> {
  const { wallet, symbol } = req;
  const table = await deps.lookupTable();
  if (!table) return fail("unavailable", "One-click hedges aren't set up yet.");
  const hedges = await deps.openHedges(wallet, symbol);
  if (hedges.length === 0) return fail("unavailable", `There's no open ${symbol} hedge to close.`);
  const [position, market] = await Promise.all([deps.position(wallet, symbol), deps.market(symbol)]);
  if (!position || position.size <= 0) {
    return fail("unavailable", `Phoenix shows no ${symbol} short in this wallet, so there's nothing to buy back.`);
  }

  // Buy back FundFlow's hedges, not shorts placed on Phoenix directly.
  const hedged = hedges.reduce((s, h) => s + Number(h.shortSize), 0);
  const size = Math.min(hedged, position.size);
  const baseUnits = size.toFixed(Math.max(0, market.lotDecimals));
  const share = Math.min(1, hedged / position.size);
  const priceLimitUsd = buyPriceLimitUsd(market.markPriceUsd, HEDGE_SLIPPAGE_BPS);
  const withdrawUsd = closeWithdrawUsd({
    marginUsd: hedges.reduce((s, h) => s + sumTokenUnits([h.marginUnits], USDC_DECIMALS), 0),
    entryUsd: position.entryUsd,
    exitLimitUsd: priceLimitUsd,
    size,
    fundingUsd: position.fundingUsd * share,
    takerFeeRate: market.takerFeeRate,
  });
  const withdrawUnits = usdToUnits(withdrawUsd, USDC_DECIMALS);

  // A market holds one kind of hedge at a time (POST /api/hedge refuses to mix them).
  const { margin, origin } = hedges[0];
  const mint = hedges[0].spotMint;
  const decimals = hedges[0].spotDecimals;
  const recordedUnits = hedges.reduce((s, h) => s + BigInt(h.spotUnits), BigInt(0));
  let spotUnits = recordedUnits;
  let built: CheckedBuild | HedgeFailure;
  let jupiter: JupiterBuild | null = null;

  if (margin === "usdc") {
    const [balances, phoenix] = await Promise.all([
      deps.balances(wallet, mint),
      deps.phoenixCloseInstructions({ authority: wallet, symbol, baseUnits, priceLimitUsd, withdrawUnits }),
    ]);
    if (origin === "held") {
      // Kept tokens stay in the wallet: buy back and withdraw the USDC.
      built = await buildDirect({ wallet, table, phoenix, shortfalls: (lamportsNeeded) => unitsShort(BigInt(balances.lamports), lamportsNeeded, SOL_DECIMALS, "SOL"), deps });
    } else {
      const atomic = await buildAtomic({
        wallet,
        table,
        phoenix: async () => phoenix,
        jupiterBuild: (maxAccounts) =>
          deps.jupiterBuild({ inputMint: mint, outputMint: USDC_MINT, amountUnits: spotUnits, taker: wallet, maxAccounts }),
        // Native SOL: the spot leg and the fees come out of the same balance.
        shortfalls: (lamportsNeeded) =>
          mint === SOL_MINT
            ? unitsShort(BigInt(balances.lamports), lamportsNeeded + spotUnits, SOL_DECIMALS, "SOL")
            : [
                ...unitsShort(balances.spotUnits, spotUnits, decimals, symbol),
                ...unitsShort(BigInt(balances.lamports), lamportsNeeded, SOL_DECIMALS, "SOL"),
              ],
        deps,
      });
      built = atomic;
      if (atomic.ok) jupiter = atomic.jupiter;
    }
  } else {
    const [assets, held, balances] = await Promise.all([
      deps.collateralAssets(),
      deps.traderCollateral(wallet, margin),
      deps.balances(wallet, mint),
    ]);
    // Phoenix refuses to release spot margin while its price feed is stale.
    if (assets.find((a) => a.symbol === margin)?.oracle?.stale) {
      return fail("unavailable", `${margin}'s price feed on Phoenix is stale; try again in a few minutes.`);
    }
    // What's left of the hedges' deposits on Phoenix (less if Phoenix sold some of it in a liquidation).
    spotUnits = held.units < recordedUnits ? held.units : recordedUnits;
    if (spotUnits === BigInt(0)) return fail("unavailable", `Phoenix shows no ${margin} margin in this wallet to withdraw.`);
    const phoenix = await deps.phoenixEfficientCloseInstructions({
      authority: wallet,
      symbol,
      baseUnits,
      priceLimitUsd,
      // Native SOL is lamports on Phoenix; Jupiter sells it from the wallet as wrapped SOL.
      mint: margin === "SOL" ? null : mint,
      marginUnits: spotUnits,
      withdrawUnits,
    });
    const shortfalls = (lamportsNeeded: bigint) => unitsShort(BigInt(balances.lamports), lamportsNeeded, SOL_DECIMALS, "SOL");
    if (origin === "held") {
      // The tokens go back to the wallet, unsold.
      built = await buildDirect({ wallet, table, before: phoenix.before, phoenix: phoenix.after, shortfalls, deps });
    } else {
      const atomic = await buildAtomic({
        wallet,
        table,
        before: phoenix.before,
        phoenix: async () => phoenix.after,
        jupiterBuild: (maxAccounts) =>
          deps.jupiterBuild({ inputMint: mint, outputMint: USDC_MINT, amountUnits: spotUnits, taker: wallet, maxAccounts }),
        shortfalls,
        deps,
      });
      built = atomic;
      if (atomic.ok) jupiter = atomic.jupiter;
    }
  }
  if (!built.ok) return built;

  return {
    ok: true,
    transaction: built.transaction,
    legs: built.legs,
    lastValidBlockHeight: built.lastValidBlockHeight.toString(),
    expiresAt: deps.now() + QUOTE_TTL_MS,
    quote: {
      symbol,
      margin,
      origin,
      spot: {
        unitsIn: spotUnits.toString(),
        decimals,
        usdcOut: (jupiter?.outAmount ?? BigInt(0)).toString(),
        minUsdcOut: (jupiter?.minOutAmount ?? BigInt(0)).toString(),
      },
      short: { baseUnits, markPriceUsd: market.markPriceUsd, priceLimitUsd },
      withdrawUnits: withdrawUnits.toString(),
      withdrawalFeeUsd: 0,
      networkFeeLamports: built.networkFeeLamports,
      computeUnitLimit: built.computeUnitLimit,
      bytes: built.bytes,
      accounts: built.accounts,
    },
  };
}
