// Closing a one-click hedge in one v0 transaction: sell the spot leg back to
// USDC on Jupiter, buy the Phoenix short back with a reduce-only market order
// that must fill completely within 1% of the mark, and withdraw the hedge's
// margin and result. Same checks as opening (src/lib/hedge.ts buildAtomic):
// it fits, it's funded, its simulation passes; otherwise nothing is signed.
import type { Address, Instruction } from "@solana/kit";

import { buildAtomic, fail, QUOTE_TTL_MS, SOL_DECIMALS, unitsShort, type HedgeDeps, type HedgeFailure } from "@/lib/hedge";
import type { HedgeOpen } from "@/lib/hedge-records";
import { HEDGE_SLIPPAGE_BPS, type Leg } from "@/lib/hedge-tx";
import { buyPriceLimitUsd, closeWithdrawUsd, sumTokenUnits, usdToUnits } from "@/lib/math";
import { USDC_MINT } from "@/lib/wallet";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_DECIMALS = 6;

export type CloseDeps = Pick<HedgeDeps, "lookupTable" | "jupiterBuild" | "missingAccounts" | "simulate" | "now"> & {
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
};

export type CloseQuote = {
  symbol: string;
  spot: { unitsIn: string; decimals: number; usdcOut: string; minUsdcOut: string };
  short: { baseUnits: string; markPriceUsd: number; priceLimitUsd: number };
  withdrawUnits: string;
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

  const mint = hedges[0].spotMint;
  const decimals = hedges[0].spotDecimals;
  const spotUnits = hedges.reduce((s, h) => s + BigInt(h.spotUnits), BigInt(0));
  const [balances, phoenix] = await Promise.all([
    deps.balances(wallet, mint),
    deps.phoenixCloseInstructions({ authority: wallet, symbol, baseUnits, priceLimitUsd, withdrawUnits }),
  ]);

  const built = await buildAtomic({
    wallet,
    table,
    phoenix,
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
  if (!built.ok) return built;

  return {
    ok: true,
    transaction: built.transaction,
    legs: built.legs,
    lastValidBlockHeight: built.jupiter.blockhash.lastValidBlockHeight.toString(),
    expiresAt: deps.now() + QUOTE_TTL_MS,
    quote: {
      symbol,
      spot: {
        unitsIn: spotUnits.toString(),
        decimals,
        usdcOut: built.jupiter.outAmount.toString(),
        minUsdcOut: built.jupiter.minOutAmount.toString(),
      },
      short: { baseUnits, markPriceUsd: market.markPriceUsd, priceLimitUsd },
      withdrawUnits: withdrawUnits.toString(),
      networkFeeLamports: built.networkFeeLamports,
      computeUnitLimit: built.computeUnitLimit,
      bytes: built.bytes,
      accounts: built.accounts,
    },
  };
}
