// The efficient hedge: the spot bought is Phoenix margin for the short. One v0
// transaction (Step A, 10 Dec 2026): Phoenix's deposit sink (ReallocTrader when
// the trader account has no entry for the token yet, create the custody token
// account), Jupiter USDC → margin token paid straight into that custody
// account, SyncSpot to credit what arrived, then the USDC top-up for the
// token's haircut and the market short, which must fill completely within 1%
// of the mark or the whole transaction fails. Native SOL has no custody token
// account: Jupiter pays the wallet, which moves the swap's guaranteed minimum
// to its Phoenix trader account for SyncNative. The short is the token × its
// rate to the perp's coin (the stake-pool rate for liquid staking tokens, 1
// otherwise), to the nearest lot. Everything outside comes in as `deps`, like
// src/lib/hedge.ts, so it runs the same on recorded responses.
import { AccountRole, address, type Address, type Instruction } from "@solana/kit";

import { EFFICIENT_MARGIN_TOKENS } from "@/lib/efficient-hedge-config";
import {
  buildAtomic,
  executionRecheck,
  fail,
  leverageAllowed,
  leverageQuote,
  QUOTE_TTL_MS,
  SOL_DECIMALS,
  unitsShort,
  type EfficientQuote,
  type HedgeBuild,
  type HedgeDeps,
  type HedgeFailure,
} from "@/lib/hedge";
import { HEDGE_SLIPPAGE_BPS, parseJupiterBuild, type JupiterBuild } from "@/lib/hedge-tx";
import {
  capHeadroom,
  efficientCapitalUsd,
  efficientTopUpUsd,
  formatTokenAmount,
  formatUsd,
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
/** The mint Jupiter and CoinGecko use for SOL; Phoenix holds native SOL as lamports. */
export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
/**
 * Rent ReallocTrader adds for one more entry in the trader account: 40 bytes
 * (5,360 → 5,400 in Step A's simulation) × 6,960 lamports per byte.
 */
const TRADER_ENTRY_RENT_LAMPORTS = BigInt(40 * 6_960);
const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_DECIMALS_SHOWN = 4;

/** A Phoenix perp as an efficient hedge sees it: price, lot, taker fee and margin tiers. */
export type MarginMarket = {
  markPriceUsd: number;
  lotDecimals: number;
  takerFeeRate: number;
  leverageTiers: { maxLeverage: number; maxSizeBaseLots: number }[];
  maintenanceBps: number | null;
};

export type EfficientHedgeDeps = Pick<
  HedgeDeps,
  | "lookupTable"
  | "traderActivated"
  | "balances"
  | "jupiterBuild"
  | "dexLabel"
  | "phoenixInstructions"
  | "missingAccounts"
  | "simulate"
  | "fundingRate"
  | "exitLiquidityUsd"
  | "now"
> & {
  /** NEXT_PUBLIC_EFFICIENT_HEDGE is on. */
  enabled: boolean;
  market(symbol: string): Promise<MarginMarket>;
  /** Phoenix's spot collateral registry, live. */
  collateralAssets(): Promise<MarginAsset[]>;
  /** Underlying per token, from the token's stake pool (liquid staking tokens). */
  stakePoolRate(symbol: string): Promise<number>;
  /** The wallet's balance of the token on Phoenix (raw units), its per-trader cap if Phoenix reports one, and whether the trader account has an entry for it. */
  traderCollateral(wallet: Address, symbol: string): Promise<{ units: bigint; maxUnits: bigint | null; hasEntry: boolean }>;
  /** Phoenix's deposit sink for the token (`mint` null: native SOL): where to pay it, and the instructions around the payment. */
  depositSink(input: { authority: Address; mint: string | null; realloc: boolean }): Promise<{ destination: Address; before: Instruction[]; after: Instruction[] }>;
};

/** `leverage`: 1× (the full haircut topped up in USDC) up to the token's 1 ÷ (1 − discount) (no top-up). `excludeDexes`: as HedgeRequest. */
export type EfficientHedgeRequest = { wallet: Address; symbol: string; amountUsd: number; margin: string; leverage: number; excludeDexes?: readonly string[] };

/** The registry's entry for `margin` when it can back a `symbol` short right now, or why not. */
function usableMargin(assets: readonly MarginAsset[], margin: string, symbol: string): { asset: MarginAsset } | HedgeFailure {
  const asset = assets.find((a) => a.symbol === margin);
  if (!asset || !asset.isActive) return fail("unavailable", `${margin} isn't active as Phoenix margin right now.`);
  if (asset.perpSymbol?.toUpperCase() !== symbol.toUpperCase()) return fail("unavailable", `${margin} can't be margin for a ${symbol} short.`);
  if (asset.oracle?.stale) return fail("unavailable", `${margin}'s price feed on Phoenix is stale; try again in a few minutes.`);
  return { asset };
}

/** Everything a hedge with a margin token knows before it moves any: the checks, the market, the stake-pool rate, balances and caps. */
export type MarginContext = {
  table: { address: Address; addresses: Address[] };
  asset: MarginAsset;
  /** The token's mint as Jupiter knows it (wrapped SOL for native SOL). */
  mint: string;
  native: boolean;
  market: MarginMarket;
  /** Perp coin per token: the stake-pool rate for liquid staking tokens, 1 otherwise. */
  rate: number;
  balances: { lamports: number; usdcUnits: bigint };
  realloc: boolean;
  sink: { destination: Address; before: Instruction[]; after: Instruction[] };
  priceLimitUsd: number;
  traderRoom: bigint;
  globalRoom: bigint;
};

/** The flag, the token's rollout, the lookup table, Phoenix activation and the live registry, then everything the build needs. */
export async function marginContext(
  req: { wallet: Address; symbol: string; margin: string },
  deps: EfficientHedgeDeps
): Promise<MarginContext | HedgeFailure> {
  const { wallet, symbol, margin } = req;
  if (!deps.enabled) return fail("unavailable", "Efficient hedges aren't switched on yet.");
  if (!EFFICIENT_MARGIN_TOKENS.includes(margin)) return fail("unavailable", `FundFlow doesn't hedge with ${margin} as margin yet.`);
  const table = await deps.lookupTable();
  if (!table) return fail("unavailable", "One-click hedges aren't set up yet.");

  const [activated, assets] = await Promise.all([deps.traderActivated(wallet), deps.collateralAssets()]);
  if (!activated) return fail("notActivated", "Activate on Phoenix first.");
  const usable = usableMargin(assets, margin, symbol);
  if ("ok" in usable) return usable;
  const { asset } = usable;

  const [market, rate, held, balances] = await Promise.all([
    deps.market(symbol),
    // Liquid staking tokens are priced by their own oracle and convert to SOL at the stake pool's rate.
    asset.oracle ? deps.stakePoolRate(margin) : 1,
    deps.traderCollateral(wallet, margin),
    deps.balances(wallet),
  ]);
  const realloc = !held.hasEntry;
  return {
    table,
    asset,
    mint: asset.mint ?? WRAPPED_SOL_MINT,
    native: asset.mint === null,
    market,
    rate,
    balances,
    realloc,
    sink: await deps.depositSink({ authority: wallet, mint: asset.mint, realloc }),
    priceLimitUsd: sellPriceLimitUsd(market.markPriceUsd, HEDGE_SLIPPAGE_BPS),
    traderRoom: capHeadroom(held.maxUnits ?? asset.maxPerTraderUnits, held.units),
    globalRoom: capHeadroom(asset.maxGlobalUnits, asset.currGlobalUnits),
  };
}

/**
 * Refuses a deposit the caps can't take whole: SyncSpot and SyncNative credit
 * only what the caps allow and leave the rest uncounted, silently.
 */
export function capRefusal(ctx: MarginContext, units: bigint): HedgeFailure | null {
  const room =
    units > ctx.traderRoom ? { units: ctx.traderRoom, cap: "its per-trader cap" } : units > ctx.globalRoom ? { units: ctx.globalRoom, cap: "Phoenix's overall cap" } : null;
  if (!room) return null;
  const [would, left] = [units, room.units].map((u) => formatTokenAmount(sumTokenUnits([u.toString()], ctx.asset.decimals), TOKEN_DECIMALS_SHOWN));
  return fail("cap", `This would put ${would} ${ctx.asset.symbol} on Phoenix; ${room.cap} leaves room for ${left}.`);
}

/** The short for `units` of the margin token: units × rate, to the nearest lot; or why it's too small. */
export function marginShort(ctx: MarginContext, symbol: string, units: bigint): string | HedgeFailure {
  const baseUnits = lstShortBaseUnits(sumTokenUnits([units.toString()], ctx.asset.decimals), ctx.rate, ctx.market.lotDecimals);
  if (Number(baseUnits) > 0) return baseUnits;
  const lot = lotSize(ctx.market.lotDecimals);
  return fail("tooSmall", `Phoenix's smallest ${symbol} short is ${lot} ${symbol} (about ${formatUsd(Number(lot) * ctx.market.markPriceUsd)}). Enter a larger size.`);
}

/** Lamports the wallet pays Phoenix for the trader account's new entry, when it needs one. */
export const reallocLamports = (ctx: MarginContext) => (ctx.realloc ? TRADER_ENTRY_RENT_LAMPORTS : BigInt(0));

/** `quote.efficient` for `marginUnits` of the token backing `baseUnits` of short, with `topUpUsd` of USDC for its haircut on `spotUsd`. */
export function efficientQuote(
  ctx: MarginContext,
  input: { spotUsd: number; topUpUsd: number; leverage: number; marginUnits: bigint; marginMinUnits: bigint; baseUnits: string }
): EfficientQuote {
  const { asset, market } = ctx;
  const shortUnits = Number(input.baseUnits);
  const sizeLots = Math.round(shortUnits * 10 ** market.lotDecimals);
  const maintenance = market.maintenanceBps === null ? null : maintenanceMarginFraction(market.leverageTiers, sizeLots, market.maintenanceBps);
  return {
    margin: asset.symbol,
    marginMint: ctx.mint,
    marginUnits: input.marginUnits.toString(),
    marginMinUnits: input.marginMinUnits.toString(),
    marginDecimals: asset.decimals,
    exchangeRate: ctx.rate,
    discountBps: asset.discountBps,
    topUpUsdcUnits: usdToUnits(input.topUpUsd, USDC_DECIMALS).toString(),
    capitalUsd: efficientCapitalUsd(input.spotUsd, asset.discountBps, input.leverage),
    staleLiquidationPriceUsd:
      maintenance === null
        ? null
        : usdcOnlyLiquidationPriceUsd({
            collateralUsd: input.topUpUsd - takerFeeUsd(shortUnits, market.markPriceUsd, market.takerFeeRate),
            shortUnits,
            entryPriceUsd: market.markPriceUsd,
            maintenanceFraction: maintenance,
          }),
  };
}

/** System Program transfer of `lamports` from the wallet (signer) to `to`. */
export function solTransfer(from: Address, to: Address, lamports: bigint): Instruction {
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, 2, true);
  view.setBigUint64(4, lamports, true);
  return {
    programAddress: SYSTEM_PROGRAM,
    accounts: [
      { address: from, role: AccountRole.WRITABLE_SIGNER },
      { address: to, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

/** SPL Token transfer of `units` from the wallet's token account `source` to `destination`. */
export function tokenTransfer(source: Address, destination: Address, owner: Address, units: bigint): Instruction {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, units, true);
  return {
    programAddress: TOKEN_PROGRAM,
    accounts: [
      { address: source, role: AccountRole.WRITABLE },
      { address: destination, role: AccountRole.WRITABLE },
      { address: owner, role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
}

export async function buildEfficientHedge(req: EfficientHedgeRequest, deps: EfficientHedgeDeps): Promise<HedgeBuild> {
  const { wallet, symbol, amountUsd, leverage } = req;
  const ctx = await marginContext(req, deps);
  if ("ok" in ctx) return ctx;
  const { asset, market, sink, priceLimitUsd } = ctx;
  const margin = { discountBps: asset.discountBps, exchangeRate: ctx.rate };
  const allowed = leverageAllowed({ symbol, leverage, notionalUsd: amountUsd, market, margin });
  if ("ok" in allowed) return allowed;
  // Exit liquidity is the margin token's: it is what gets sold to close.
  const refusal = await executionRecheck({ symbol, mint: ctx.mint, token: asset.symbol, amountUsd }, deps);
  if (refusal) return refusal;

  const swapUnits = usdToUnits(amountUsd, USDC_DECIMALS);
  const topUpUsd = efficientTopUpUsd(amountUsd, asset.discountBps, leverage);
  const topUpUnits = usdToUnits(topUpUsd, USDC_DECIMALS);
  // What reaches Phoenix: an SPL token's whole output lands in custody; native SOL moves the swap's guaranteed minimum.
  const deposited = (jupiter: JupiterBuild) => (ctx.native ? jupiter.minOutAmount : jupiter.outAmount);

  const built = await buildAtomic({
    wallet,
    table: ctx.table,
    before: sink.before,
    phoenix: async (jupiter) => {
      const units = deposited(jupiter);
      const refusal = capRefusal(ctx, units);
      if (refusal) return refusal;
      const baseUnits = marginShort(ctx, symbol, units);
      if (typeof baseUnits !== "string") return baseUnits;
      const short = await deps.phoenixInstructions({ authority: wallet, symbol, baseUnits, priceLimitUsd, depositUnits: topUpUnits });
      return [...(ctx.native ? [solTransfer(wallet, sink.destination, units)] : []), ...sink.after, ...short];
    },
    jupiterBuild: async (maxAccounts, excludeDexes) =>
      withoutUnusedTokenAccounts(
        await deps.jupiterBuild({
          inputMint: USDC_MINT,
          outputMint: ctx.mint,
          amountUnits: swapUnits,
          taker: wallet,
          maxAccounts,
          excludeDexes,
          ...(ctx.native ? {} : { destinationTokenAccount: sink.destination }),
        })
      ),
    excludeDexes: req.excludeDexes,
    shortfalls: (lamportsNeeded) => [
      ...unitsShort(ctx.balances.usdcUnits, swapUnits + topUpUnits, USDC_DECIMALS, "USDC"),
      ...unitsShort(BigInt(ctx.balances.lamports), lamportsNeeded + reallocLamports(ctx), SOL_DECIMALS, "SOL"),
    ],
    deps,
  });
  if (!built.ok) return built;
  const { jupiter } = built;
  const units = deposited(jupiter);
  const baseUnits = marginShort(ctx, symbol, units);
  if (typeof baseUnits !== "string") return baseUnits;

  return {
    ok: true,
    transaction: built.transaction,
    legs: built.legs,
    lastValidBlockHeight: built.lastValidBlockHeight.toString(),
    expiresAt: deps.now() + QUOTE_TTL_MS,
    quotedAt: built.quotedAt,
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
      efficient: efficientQuote(ctx, { spotUsd: amountUsd, topUpUsd, leverage, marginUnits: units, marginMinUnits: jupiter.minOutAmount, baseUnits }),
      ...leverageQuote({ leverage, maxLeverage: allowed.maxLeverage, market, margin, baseUnits }),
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
