// The efficient hedge: the spot bought is Phoenix margin for the short. One v0
// transaction (Step A, 10 Dec 2026): Phoenix's deposit sink (ReallocTrader when
// the trader account has no entry for the token yet, create the custody token
// account), Jupiter USDC → margin token paid straight into that custody
// account, SyncSpot to credit what arrived, then the USDC top-up for the
// token's haircut and the market short, which must fill completely within 1%
// of the mark or the whole transaction fails. The short is the token bought ×
// its stake-pool rate, to the nearest lot. Everything outside comes in as
// `deps`, like src/lib/hedge.ts, so it runs the same on recorded responses.
import type { Address, Instruction } from "@solana/kit";

import { EFFICIENT_MARGIN_TOKENS } from "@/lib/efficient-hedge-config";
import { buildAtomic, fail, QUOTE_TTL_MS, SOL_DECIMALS, unitsShort, type HedgeBuild, type HedgeDeps, type HedgeFailure } from "@/lib/hedge";
import { HEDGE_SLIPPAGE_BPS, parseJupiterBuild, type JupiterBuild } from "@/lib/hedge-tx";
import {
  capHeadroom,
  efficientCapitalUsd,
  formatTokenAmount,
  formatUsd,
  haircutTopUpUsd,
  lotSize,
  lstShortBaseUnits,
  maintenanceMarginFraction,
  sellPriceLimitUsd,
  sumTokenUnits,
  takerFeeUsd,
  usdcOnlyLiquidationPriceUsd,
  usdToUnits,
} from "@/lib/math";
import type { MarginAsset } from "@/lib/phoenix-collateral";
import { USDC_MINT } from "@/lib/wallet";

const USDC_DECIMALS = 6;
/**
 * Rent ReallocTrader adds for one more entry in the trader account: 40 bytes
 * (5,360 → 5,400 in Step A's simulation) × 6,960 lamports per byte.
 */
const TRADER_ENTRY_RENT_LAMPORTS = BigInt(40 * 6_960);
const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const TOKEN_DECIMALS_SHOWN = 4;

export type EfficientHedgeDeps = Pick<
  HedgeDeps,
  "lookupTable" | "traderActivated" | "balances" | "jupiterBuild" | "phoenixInstructions" | "missingAccounts" | "simulate" | "now"
> & {
  /** NEXT_PUBLIC_EFFICIENT_HEDGE is on. */
  enabled: boolean;
  market(symbol: string): Promise<{
    markPriceUsd: number;
    lotDecimals: number;
    takerFeeRate: number;
    leverageTiers: { maxLeverage: number; maxSizeBaseLots: number }[];
    maintenanceBps: number | null;
  }>;
  /** Phoenix's spot collateral registry, live. */
  collateralAssets(): Promise<MarginAsset[]>;
  /** Underlying per token, from the token's stake pool. */
  stakePoolRate(symbol: string): Promise<number>;
  /** The wallet's balance of the token on Phoenix (raw units), its per-trader cap if Phoenix reports one, and whether the trader account has an entry for it. */
  traderCollateral(wallet: Address, symbol: string): Promise<{ units: bigint; maxUnits: bigint | null; hasEntry: boolean }>;
  /** Phoenix's deposit sink for the token: custody account to pay into, and the instructions around the payment. */
  depositSink(input: { authority: Address; mint: string; realloc: boolean }): Promise<{ destination: Address; before: Instruction[]; after: Instruction[] }>;
};

export type EfficientHedgeRequest = { wallet: Address; symbol: string; amountUsd: number; margin: string };

/** The registry's entry for `margin` when it can back a `symbol` short right now, or why not. */
export function usableMargin(assets: readonly MarginAsset[], margin: string, symbol: string): { asset: MarginAsset; mint: string } | HedgeFailure {
  const asset = assets.find((a) => a.symbol === margin);
  if (!asset || !asset.isActive || !asset.mint) return fail("unavailable", `${margin} isn't active as Phoenix margin right now.`);
  if (asset.perpSymbol?.toUpperCase() !== symbol.toUpperCase()) return fail("unavailable", `${margin} can't be margin for a ${symbol} short.`);
  if (asset.oracle?.stale) return fail("unavailable", `${margin}'s price feed on Phoenix is stale; try again in a few minutes.`);
  return { asset, mint: asset.mint };
}

export async function buildEfficientHedge(req: EfficientHedgeRequest, deps: EfficientHedgeDeps): Promise<HedgeBuild> {
  const { wallet, symbol, amountUsd, margin } = req;
  if (!deps.enabled) return fail("unavailable", "Efficient hedges aren't switched on yet.");
  if (!EFFICIENT_MARGIN_TOKENS.includes(margin)) return fail("unavailable", `FundFlow doesn't hedge with ${margin} as margin yet.`);
  const table = await deps.lookupTable();
  if (!table) return fail("unavailable", "One-click hedges aren't set up yet.");

  const [activated, assets] = await Promise.all([deps.traderActivated(wallet), deps.collateralAssets()]);
  if (!activated) return fail("notActivated", "Activate on Phoenix first.");
  const usable = usableMargin(assets, margin, symbol);
  if ("ok" in usable) return usable;
  const { asset, mint } = usable;

  const [market, rate, held, balances] = await Promise.all([
    deps.market(symbol),
    deps.stakePoolRate(margin),
    deps.traderCollateral(wallet, margin),
    deps.balances(wallet),
  ]);
  const realloc = !held.hasEntry;
  const sink = await deps.depositSink({ authority: wallet, mint, realloc });

  const swapUnits = usdToUnits(amountUsd, USDC_DECIMALS);
  const topUpUsd = haircutTopUpUsd(amountUsd, asset.discountBps);
  const topUpUnits = usdToUnits(topUpUsd, USDC_DECIMALS);
  const priceLimitUsd = sellPriceLimitUsd(market.markPriceUsd, HEDGE_SLIPPAGE_BPS);
  const traderRoom = capHeadroom(held.maxUnits ?? asset.maxPerTraderUnits, held.units);
  const globalRoom = capHeadroom(asset.maxGlobalUnits, asset.currGlobalUnits);
  const shortOf = (jupiter: JupiterBuild) =>
    lstShortBaseUnits(sumTokenUnits([jupiter.outAmount.toString()], asset.decimals), rate, market.lotDecimals);

  const built = await buildAtomic({
    wallet,
    table,
    before: sink.before,
    // SyncSpot credits only what the caps allow and leaves the rest uncounted, silently: refuse instead.
    phoenix: async (jupiter) => {
      const out = jupiter.outAmount;
      const room = out > traderRoom ? { units: traderRoom, cap: "its per-trader cap" } : out > globalRoom ? { units: globalRoom, cap: "Phoenix's overall cap" } : null;
      if (room) {
        const [would, left] = [out, room.units].map((u) => formatTokenAmount(sumTokenUnits([u.toString()], asset.decimals), TOKEN_DECIMALS_SHOWN));
        return fail("cap", `This would put ${would} ${margin} on Phoenix; ${room.cap} leaves room for ${left}.`);
      }
      const baseUnits = shortOf(jupiter);
      if (Number(baseUnits) === 0) {
        const lot = lotSize(market.lotDecimals);
        return fail(
          "tooSmall",
          `Phoenix's smallest ${symbol} short is ${lot} ${symbol} (about ${formatUsd(Number(lot) * market.markPriceUsd)}). Enter a larger size.`
        );
      }
      const short = await deps.phoenixInstructions({ authority: wallet, symbol, baseUnits, priceLimitUsd, depositUnits: topUpUnits });
      return [...sink.after, ...short];
    },
    jupiterBuild: async (maxAccounts) =>
      withoutUnusedTokenAccounts(
        await deps.jupiterBuild({
          inputMint: USDC_MINT,
          outputMint: mint,
          amountUnits: swapUnits,
          taker: wallet,
          maxAccounts,
          destinationTokenAccount: sink.destination,
        })
      ),
    shortfalls: (lamportsNeeded) => [
      ...unitsShort(balances.usdcUnits, swapUnits + topUpUnits, USDC_DECIMALS, "USDC"),
      ...unitsShort(BigInt(balances.lamports), lamportsNeeded + (realloc ? TRADER_ENTRY_RENT_LAMPORTS : BigInt(0)), SOL_DECIMALS, "SOL"),
    ],
    deps,
  });
  if (!built.ok) return built;
  const { jupiter } = built;
  const baseUnits = shortOf(jupiter);
  const shortUnits = Number(baseUnits);
  const sizeLots = Math.round(shortUnits * 10 ** market.lotDecimals);
  const maintenance = market.maintenanceBps === null ? null : maintenanceMarginFraction(market.leverageTiers, sizeLots, market.maintenanceBps);

  return {
    ok: true,
    transaction: built.transaction,
    legs: built.legs,
    lastValidBlockHeight: jupiter.blockhash.lastValidBlockHeight.toString(),
    expiresAt: deps.now() + QUOTE_TTL_MS,
    quote: {
      symbol,
      amountUsd,
      spot: {
        usdcIn: jupiter.inAmount.toString(),
        tokensOut: jupiter.outAmount.toString(),
        minTokensOut: jupiter.minOutAmount.toString(),
        decimals: asset.decimals,
        priceImpactPct: jupiter.priceImpactPct,
      },
      short: { baseUnits, lotSize: lotSize(market.lotDecimals), markPriceUsd: market.markPriceUsd, priceLimitUsd },
      usdcUnits: (swapUnits + topUpUnits).toString(),
      networkFeeLamports: built.networkFeeLamports,
      computeUnitLimit: built.computeUnitLimit,
      bytes: built.bytes,
      accounts: built.accounts,
      efficient: {
        margin,
        marginMint: mint,
        marginUnits: jupiter.outAmount.toString(),
        marginMinUnits: jupiter.minOutAmount.toString(),
        marginDecimals: asset.decimals,
        exchangeRate: rate,
        discountBps: asset.discountBps,
        topUpUsdcUnits: topUpUnits.toString(),
        capitalUsd: efficientCapitalUsd(amountUsd, asset.discountBps),
        staleLiquidationPriceUsd:
          maintenance === null
            ? null
            : usdcOnlyLiquidationPriceUsd({
                collateralUsd: topUpUsd - takerFeeUsd(shortUnits, market.markPriceUsd, market.takerFeeRate),
                shortUnits,
                entryPriceUsd: market.markPriceUsd,
                maintenanceFraction: maintenance,
              }),
      },
    },
  };
}

/**
 * Jupiter creates the taker's own token account for the output even when it
 * pays into another account. Drop token-account creations no other Jupiter
 * instruction uses, so the wallet doesn't pay rent for an account it never
 * needs (Step A: the route referenced it only some of the time).
 */
export function withoutUnusedTokenAccounts(json: unknown): unknown {
  const { raw } = parseJupiterBuild(json);
  const rest = [raw.swapInstruction, ...(raw.cleanupInstruction ? [raw.cleanupInstruction] : []), ...raw.otherInstructions];
  const used = new Set(rest.flatMap((ix) => ix.accounts.map((a) => a.pubkey)));
  return {
    ...raw,
    setupInstructions: raw.setupInstructions.filter(
      (ix) => ix.programId !== ASSOCIATED_TOKEN_PROGRAM || used.has(ix.accounts[1]?.pubkey ?? "")
    ),
  };
}
