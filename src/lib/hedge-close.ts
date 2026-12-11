// Closing a one-click hedge in one v0 transaction: sell the spot leg back to
// USDC on Jupiter, buy the Phoenix short back with a reduce-only market order
// that must fill completely within 1% of the mark, and withdraw the hedge's
// margin and result. The spot sold is what the hedges recorded, capped at what
// the wallet holds now (native SOL: after the transaction's own fees and the
// wallet's minimum). An efficient hedge's spot is Phoenix margin: buy back,
// withdraw the margin token from Phoenix, sell it on Jupiter, withdraw the
// USDC top-up and result. Same checks as opening
// (src/lib/hedge.ts): it fits, it's funded, its simulation passes; otherwise
// nothing is signed.
import type { Address, Instruction } from "@solana/kit";

import {
  buildAtomic,
  fail,
  QUOTE_TTL_MS,
  SOL_DECIMALS,
  unitsShort,
  type AtomicBuild,
  type HedgeDeps,
  type HedgeFailure,
} from "@/lib/hedge";
import type { HedgeMargin } from "@/lib/efficient-hedge-config";
import type { HedgeOpen } from "@/lib/hedge-records";
import { HEDGE_SLIPPAGE_BPS, type Leg } from "@/lib/hedge-tx";
import { buyPriceLimitUsd, closeWithdrawUsd, sumTokenUnits, usdToUnits } from "@/lib/math";
import type { MarginAsset } from "@/lib/phoenix-collateral";
import { USDC_MINT } from "@/lib/wallet";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_DECIMALS = 6;

export type CloseDeps = Pick<HedgeDeps, "lookupTable" | "jupiterBuild" | "dexLabel" | "missingAccounts" | "simulate" | "now"> & {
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
  spot: { unitsIn: string; decimals: number; usdcOut: string; minUsdcOut: string };
  short: { baseUnits: string; markPriceUsd: number; priceLimitUsd: number };
  withdrawUnits: string;
  networkFeeLamports: number;
  computeUnitLimit: number;
  bytes: number;
  accounts: number;
};

/** `quotedAt`: server time (ms) when the Jupiter route in the transaction was fetched. */
export type HedgeCloseBuild =
  | { ok: true; transaction: string; legs: Leg[]; lastValidBlockHeight: string; expiresAt: number; quotedAt: number; quote: CloseQuote }
  | HedgeFailure;

/** `excludeDexes`: Jupiter DEX labels the spot route must avoid (a pool that failed before). */
export async function buildHedgeClose(
  req: { wallet: Address; symbol: string; excludeDexes?: readonly string[] },
  deps: CloseDeps
): Promise<HedgeCloseBuild> {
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
  const { margin } = hedges[0];
  const mint = hedges[0].spotMint;
  const decimals = hedges[0].spotDecimals;
  const recordedUnits = hedges.reduce((s, h) => s + BigInt(h.spotUnits), BigInt(0));
  let spotUnits = recordedUnits;
  let built: AtomicBuild | HedgeFailure;
  const common = {
    wallet,
    table,
    excludeDexes: req.excludeDexes,
    closing: true,
    jupiterBuild: (maxAccounts: number, excludeDexes: readonly string[]) =>
      deps.jupiterBuild({ inputMint: mint, outputMint: USDC_MINT, amountUnits: spotUnits, taker: wallet, maxAccounts, excludeDexes }),
    deps,
  };

  if (margin === "usdc") {
    const [balances, phoenix] = await Promise.all([
      deps.balances(wallet, mint),
      deps.phoenixCloseInstructions({ authority: wallet, symbol, baseUnits, priceLimitUsd, withdrawUnits }),
    ]);
    const lamports = BigInt(balances.lamports);
    // Never sell more than the wallet holds now.
    spotUnits = min(recordedUnits, balances.spotUnits);
    if (mint !== SOL_MINT) {
      if (spotUnits === BigInt(0)) return fail("funds", `This wallet holds no ${symbol} to sell.`);
      built = await buildAtomic({
        ...common,
        phoenix: async () => phoenix,
        shortfalls: (lamportsNeeded) => unitsShort(lamports, lamportsNeeded, SOL_DECIMALS, "SOL"),
      });
    } else {
      // Native SOL: the spot leg and the transaction's own lamports (fee, new
      // accounts, the wallet's minimum) come out of one balance. When both don't
      // fit, sell what's left after the transaction's needs, quoted again.
      const seen: { lamportsNeeded: bigint | null } = { lamportsNeeded: null };
      const build = () =>
        buildAtomic({
          ...common,
          phoenix: async () => phoenix,
          shortfalls: (lamportsNeeded) => {
            seen.lamportsNeeded = lamportsNeeded;
            return unitsShort(lamports, lamportsNeeded + spotUnits, SOL_DECIMALS, "SOL");
          },
        });
      built = await build();
      const needed = seen.lamportsNeeded;
      if (!built.ok && built.kind === "funds" && needed !== null) {
        if (lamports <= needed) {
          const short = unitsShort(lamports, needed + BigInt(1), SOL_DECIMALS, "SOL");
          return fail("funds", `You need ${short.join(" and ")} to pay the network fee and keep your wallet's minimum balance.`);
        }
        spotUnits = min(recordedUnits, lamports - needed);
        built = await build();
      }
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
    spotUnits = min(held.units, recordedUnits);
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
    built = await buildAtomic({
      ...common,
      before: phoenix.before,
      phoenix: async () => phoenix.after,
      shortfalls: (lamportsNeeded) => unitsShort(BigInt(balances.lamports), lamportsNeeded, SOL_DECIMALS, "SOL"),
    });
  }
  if (!built.ok) return built;

  return {
    ok: true,
    transaction: built.transaction,
    legs: built.legs,
    lastValidBlockHeight: built.lastValidBlockHeight.toString(),
    expiresAt: deps.now() + QUOTE_TTL_MS,
    quotedAt: built.quotedAt,
    quote: {
      symbol,
      margin,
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

const min = (a: bigint, b: bigint) => (a < b ? a : b);
