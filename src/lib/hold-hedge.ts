// Hedging tokens the wallet already holds: no spot buy, one transaction the
// wallet signs, simulated before it's offered.
//  - A Phoenix margin token (JitoSOL, hSOL, SOL, cbBTC, wETH, wHYPE): move the
//    held units into Phoenix (SPL transfer into the custody token account +
//    SyncSpot; native SOL as lamports to the trader account + SyncNative), the
//    USDC top-up for the token's haircut, and the short (units × rate, to the
//    nearest lot), with the efficient hedge's checks (src/lib/efficient-hedge.ts).
//  - Any other spot token the scanner hedges, xStocks above all ("keep your
//    shares"): the tokens stay in the wallet; USDC margin worth the holding
//    and the short of the same dollar size on its Phoenix market. A memo names
//    the held tokens, so the hedge's record can read them from the chain.
import { getAddressEncoder, getProgramDerivedAddress, address, type Address, type Instruction } from "@solana/kit";

import {
  capRefusal,
  efficientQuote,
  marginContext,
  marginShort,
  reallocLamports,
  solTransfer,
  tokenTransfer,
  type EfficientHedgeDeps,
} from "@/lib/efficient-hedge";
import { buildDirect, fail, QUOTE_TTL_MS, SOL_DECIMALS, unitsShort, type DirectDeps, type HedgeBuild, type HedgeDeps } from "@/lib/hedge";
import { HEDGE_SLIPPAGE_BPS } from "@/lib/hedge-tx";
import {
  baseUnitsForUsd,
  formatUsd,
  heldHedgeUsdcUsd,
  heldUiAmount,
  lotSize,
  sellPriceLimitUsd,
  sumTokenUnits,
  usdToUnits,
  valueUsd,
} from "@/lib/math";

const USDC_DECIMALS = 6;
const ASSOCIATED_TOKEN_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const MEMO_PROGRAM = address("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
/** Memo a kept-tokens hedge carries: `fundflow:hold <mint> <raw units>`. */
export const HOLD_MEMO_PREFIX = "fundflow:hold";

export type HoldHedgeDeps = EfficientHedgeDeps &
  DirectDeps &
  Pick<HedgeDeps, "spotDecimals"> & {
    /**
     * Raw units of `mint` in the wallet's own token account (lamports for wrapped
     * SOL's mint), and UI tokens per raw unit as the RPC reports them, which
     * includes Token-2022 scaled amounts such as xStocks' share multiplier.
     */
    heldToken(wallet: Address, mint: string): Promise<{ units: bigint; uiPerUnit: number }>;
    /** Dollars per UI token, from Jupiter; null when it has no price. */
    spotPriceUsd(mint: string): Promise<number | null>;
  };

export type HoldHedgeRequest = {
  wallet: Address;
  symbol: string;
  /** "usdc": keep the tokens in the wallet, USDC margin. A margin token: the held tokens become the margin. */
  margin: string;
  hold: { mint: string; units: bigint };
};

/** The wallet's associated token account for a (classic SPL Token) mint. */
export async function associatedTokenAccount(owner: Address, mint: string): Promise<Address> {
  const encode = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: ASSOCIATED_TOKEN_PROGRAM,
    seeds: [encode.encode(owner), encode.encode(TOKEN_PROGRAM), encode.encode(address(mint))],
  });
  return ata;
}

/** The memo instruction naming the held tokens a kept-tokens hedge covers. */
export function holdMemo(mint: string, units: bigint): Instruction {
  return { programAddress: MEMO_PROGRAM, accounts: [], data: new TextEncoder().encode(`${HOLD_MEMO_PREFIX} ${mint} ${units}`) };
}

export async function buildHoldHedge(req: HoldHedgeRequest, deps: HoldHedgeDeps): Promise<HedgeBuild> {
  if (!deps.enabled) return fail("unavailable", "Hedging tokens you already hold isn't switched on yet.");
  if (req.hold.units <= BigInt(0)) return fail("tooSmall", "Choose how much of your tokens to hedge.");
  return req.margin === "usdc" ? buildKeepHedge(req, deps) : buildMarginHold(req, deps);
}

/** Held margin tokens move into Phoenix and back the short themselves. */
async function buildMarginHold(req: HoldHedgeRequest, deps: HoldHedgeDeps): Promise<HedgeBuild> {
  const { wallet, symbol, margin } = req;
  const units = req.hold.units;
  const ctx = await marginContext({ wallet, symbol, margin }, deps);
  if ("ok" in ctx) return ctx;
  const { asset, market, sink } = ctx;
  if (req.hold.mint !== ctx.mint) return fail("unavailable", `Those tokens aren't ${margin}.`);
  const refusal = capRefusal(ctx, units);
  if (refusal) return refusal;
  const baseUnits = marginShort(ctx, symbol, units);
  if (typeof baseUnits !== "string") return baseUnits;

  const held = await deps.heldToken(wallet, ctx.mint);
  // Phoenix values liquid staking tokens with their own oracle, the rest at their perp's price.
  const spotUsd = valueUsd(sumTokenUnits([units.toString()], asset.decimals), asset.oracle?.priceUsd ?? market.markPriceUsd);
  const topUpUsd = heldHedgeUsdcUsd(spotUsd, asset.discountBps);
  const topUpUnits = usdToUnits(topUpUsd, USDC_DECIMALS);
  const [move, short] = await Promise.all([
    ctx.native ? solTransfer(wallet, sink.destination, units) : associatedTokenAccount(wallet, ctx.mint).then((source) => tokenTransfer(source, sink.destination, wallet, units)),
    deps.phoenixInstructions({ authority: wallet, symbol, baseUnits, priceLimitUsd: ctx.priceLimitUsd, depositUnits: topUpUnits }),
  ]);

  const built = await buildDirect({
    wallet,
    table: ctx.table,
    before: sink.before,
    spot: [move],
    phoenix: [...sink.after, ...short],
    // Native SOL: the hedged lamports and the fees come out of the same balance.
    shortfalls: (lamportsNeeded) => [
      ...(ctx.native ? [] : unitsShort(held.units, units, asset.decimals, margin)),
      ...unitsShort(ctx.balances.usdcUnits, topUpUnits, USDC_DECIMALS, "USDC"),
      ...unitsShort(BigInt(ctx.balances.lamports), lamportsNeeded + reallocLamports(ctx) + (ctx.native ? units : BigInt(0)), SOL_DECIMALS, "SOL"),
    ],
    deps,
  });
  if (!built.ok) return built;

  return {
    ok: true,
    transaction: built.transaction,
    legs: built.legs,
    lastValidBlockHeight: built.lastValidBlockHeight.toString(),
    expiresAt: deps.now() + QUOTE_TTL_MS,
    quote: {
      symbol,
      amountUsd: spotUsd,
      spot: { usdcIn: "0", tokensOut: units.toString(), minTokensOut: units.toString(), decimals: asset.decimals, priceImpactPct: 0 },
      short: { baseUnits, lotSize: lotSize(market.lotDecimals), markPriceUsd: market.markPriceUsd, priceLimitUsd: ctx.priceLimitUsd },
      usdcUnits: topUpUnits.toString(),
      networkFeeLamports: built.networkFeeLamports,
      computeUnitLimit: built.computeUnitLimit,
      bytes: built.bytes,
      accounts: built.accounts,
      held: true,
      efficient: efficientQuote(ctx, { spotUsd, topUpUsd, marginUnits: units, marginMinUnits: units, baseUnits }),
    },
  };
}

/** Held tokens stay in the wallet (xStocks: "keep your shares"); USDC margin worth them backs a short of the same dollar size. */
async function buildKeepHedge(req: HoldHedgeRequest, deps: HoldHedgeDeps): Promise<HedgeBuild> {
  const { wallet, symbol } = req;
  const { mint, units } = req.hold;
  const table = await deps.lookupTable();
  if (!table) return fail("unavailable", "One-click hedges aren't set up yet.");
  if (!(await deps.traderActivated(wallet))) return fail("notActivated", "Activate on Phoenix first.");

  const [held, priceUsd, market, balances, decimals] = await Promise.all([
    deps.heldToken(wallet, mint),
    deps.spotPriceUsd(mint),
    deps.market(symbol),
    deps.balances(wallet),
    deps.spotDecimals(mint),
  ]);
  if (priceUsd === null) return fail("unavailable", `Jupiter has no price for ${symbol} right now.`);
  const spotUsd = valueUsd(heldUiAmount(units, held.uiPerUnit), priceUsd);
  const baseUnits = baseUnitsForUsd(spotUsd, market.markPriceUsd, market.lotDecimals);
  if (baseUnits === "0") {
    const lot = lotSize(market.lotDecimals);
    return fail("tooSmall", `Phoenix's smallest ${symbol} short is ${lot} ${symbol} (about ${formatUsd(Number(lot) * market.markPriceUsd)}).`);
  }
  const depositUnits = usdToUnits(heldHedgeUsdcUsd(spotUsd, null), USDC_DECIMALS);
  const priceLimitUsd = sellPriceLimitUsd(market.markPriceUsd, HEDGE_SLIPPAGE_BPS);
  const short = await deps.phoenixInstructions({ authority: wallet, symbol, baseUnits, priceLimitUsd, depositUnits });

  const built = await buildDirect({
    wallet,
    table,
    spot: [holdMemo(mint, units)],
    phoenix: short,
    shortfalls: (lamportsNeeded) => [
      ...unitsShort(held.units, units, decimals, symbol),
      ...unitsShort(balances.usdcUnits, depositUnits, USDC_DECIMALS, "USDC"),
      ...unitsShort(BigInt(balances.lamports), lamportsNeeded, SOL_DECIMALS, "SOL"),
    ],
    deps,
  });
  if (!built.ok) return built;

  return {
    ok: true,
    transaction: built.transaction,
    legs: built.legs,
    lastValidBlockHeight: built.lastValidBlockHeight.toString(),
    expiresAt: deps.now() + QUOTE_TTL_MS,
    quote: {
      symbol,
      amountUsd: spotUsd,
      spot: { usdcIn: "0", tokensOut: units.toString(), minTokensOut: units.toString(), decimals, priceImpactPct: 0 },
      short: { baseUnits, lotSize: lotSize(market.lotDecimals), markPriceUsd: market.markPriceUsd, priceLimitUsd },
      usdcUnits: depositUnits.toString(),
      networkFeeLamports: built.networkFeeLamports,
      computeUnitLimit: built.computeUnitLimit,
      bytes: built.bytes,
      accounts: built.accounts,
      held: true,
    },
  };
}
