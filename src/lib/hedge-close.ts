// Closing a one-click hedge in ONE v0 transaction and ONE wallet signature
// (src/lib/hedge.ts has the shared checks): a reduce-only Phoenix buy-back of
// the hedges' short that must fill completely within 1% of the mark, the
// fee-free withdrawal of their margin and result, then the Jupiter sale of
// their coin: what the records hold, capped at what the wallet holds now
// (native SOL: after the transaction's own fees and the wallet's minimum). If
// any instruction fails, none of them executes. Records from the earlier
// two-signature flow that hold a coin without a short (spotOnly, closing)
// close with the sale alone. buildWithdraw takes idle USDC (margin no open
// hedge reserves) off Phoenix. Each is sized, funded and simulated before the
// wallet opens; otherwise nothing is signed.
import type { Address, Instruction } from "@solana/kit";

import {
  buildAtomic,
  buildPhoenixStep,
  fail,
  recordedSpotUnits,
  SOL_DECIMALS,
  stepResult,
  transactionQuote,
  unitsShort,
  WRAPPED_SOL_MINT,
  type AtomicBuild,
  type HedgeDeps,
  type HedgeFailure,
  type RecordedHedge,
  type Route,
  type StepBuild,
  type Table,
  type TransactionQuote,
} from "@/lib/hedge";
import { HEDGE_SLIPPAGE_BPS } from "@/lib/hedge-tx";
import { buyPriceLimitUsd, closeWithdrawUsd, hedgeMismatch, sumTokenUnits, usdToUnits } from "@/lib/math";
import { contractMultiplier } from "@/lib/scan-routes";
import { USDC_MINT } from "@/lib/wallet";

const USDC_DECIMALS = 6;

/**
 * Raw amounts as strings so they survive JSON. `kind`: "hedge" closes both
 * legs; "spotOnly" sells a coin an earlier two-signature hedge left without a
 * short (no Phoenix instructions, `baseUnits` "0").
 */
export type CloseQuote = TransactionQuote & {
  symbol: string;
  kind: "hedge" | "spotOnly";
  mint: string;
  decimals: number;
  /** The buy-back: base units, mark and the highest price it may fill at. */
  baseUnits: string;
  markPriceUsd: number | null;
  priceLimitUsd: number | null;
  /** USDC withdrawn from Phoenix: the hedges' margin and result at the price limit. */
  withdrawUnits: string;
  /** The sale: coins in, USDC out, and the least USDC it may return. */
  tokensInUnits: string;
  usdcOutUnits: string;
  minUsdcOutUnits: string;
  route: Route;
  /** Coins sold vs the short bought back (math.ts hedgeMismatch); 0 for a sale alone. */
  mismatch: number;
};

export type WithdrawQuote = TransactionQuote & { withdrawUnits: string };

/**
 * Closes the wallet's hedges on `symbol` in one transaction: the open ones
 * (buy-back of their recorded short, capped at the Phoenix position so shorts
 * placed on Phoenix directly stay; withdrawal; sale of their coin), else the
 * coin of earlier two-signature records left without a short (sale alone).
 * `excludeDexes`: Jupiter DEX labels the route must avoid.
 */
export async function buildClose(
  req: { wallet: Address; symbol: string; excludeDexes?: readonly string[] },
  deps: HedgeDeps
): Promise<StepBuild<CloseQuote>> {
  const { wallet, symbol } = req;
  const { open, spotOnly, closing } = await deps.hedges(wallet, symbol);
  if (open.length > 0) return closeHedge(req, open, deps);
  const unhedged = closing.length > 0 ? closing : spotOnly;
  if (unhedged.length > 0) return sell({ ...req, hedges: unhedged, kind: "spotOnly", table: null, phoenix: [], buyBack: null }, deps);
  return fail("unavailable", `There's no open ${symbol} hedge to close.`);
}

async function closeHedge(
  req: { wallet: Address; symbol: string; excludeDexes?: readonly string[] },
  open: RecordedHedge[],
  deps: HedgeDeps
): Promise<StepBuild<CloseQuote>> {
  const { wallet, symbol } = req;
  const table = await deps.lookupTable();
  if (!table) return fail("unavailable", "One-click hedges aren't set up yet.");
  const [position, market] = await Promise.all([deps.position(wallet, symbol), deps.market(symbol)]);
  if (!position || position.size <= 0) {
    return fail("unavailable", `Phoenix shows no ${symbol} short in this wallet, so there's nothing to buy back. Close it on Phoenix and Jupiter directly.`);
  }

  // Buy back FundFlow's hedges, never more than the position: reduce-only can't increase or flip it.
  const hedged = open.reduce((s, h) => s + Number(h.shortSize), 0);
  const size = Math.min(hedged, position.size);
  const baseUnits = size.toFixed(Math.max(0, market.lotDecimals));
  const share = Math.min(1, hedged / position.size);
  const priceLimitUsd = buyPriceLimitUsd(market.markPriceUsd, HEDGE_SLIPPAGE_BPS);
  // Their margin and result at the worst fill: never more than the close frees, so other positions' margin stays.
  const withdrawUsd = closeWithdrawUsd({
    marginUsd: sumTokenUnits(
      open.map((h) => h.marginUnits),
      USDC_DECIMALS
    ),
    entryUsd: position.entryUsd,
    exitLimitUsd: priceLimitUsd,
    size,
    fundingUsd: position.fundingUsd * share,
    takerFeeRate: market.takerFeeRate,
  });
  const withdrawUnits = usdToUnits(withdrawUsd, USDC_DECIMALS);
  const phoenix = await deps.phoenixBuyBackInstructions({ authority: wallet, symbol, baseUnits, priceLimitUsd, withdrawUnits });
  return sell(
    { ...req, hedges: open, kind: "hedge", table, phoenix, buyBack: { baseUnits, markPriceUsd: market.markPriceUsd, priceLimitUsd, withdrawUnits } },
    deps
  );
}

/**
 * The sale of the hedges' coin, with `phoenix` (the buy-back and withdrawal)
 * before it in the same transaction: the records' units capped at what the
 * wallet holds now. Native SOL: the coin sold and the transaction's own
 * lamports (fee, new accounts, the wallet's minimum) come out of one balance;
 * when both don't fit, it sells what's left after the transaction's needs,
 * quoted again.
 */
async function sell(
  input: {
    wallet: Address;
    symbol: string;
    excludeDexes?: readonly string[];
    hedges: RecordedHedge[];
    kind: CloseQuote["kind"];
    table: Table | null;
    phoenix: Instruction[];
    buyBack: { baseUnits: string; markPriceUsd: number; priceLimitUsd: number; withdrawUnits: bigint } | null;
  },
  deps: HedgeDeps
): Promise<StepBuild<CloseQuote>> {
  const { wallet, symbol, hedges, buyBack } = input;
  const mint = hedges[0].spotMint;
  const decimals = hedges[0].spotDecimals;
  const recordedUnits = recordedSpotUnits(hedges);
  const native = mint === WRAPPED_SOL_MINT;
  const [{ lamports: held }, heldToken] = await Promise.all([deps.walletBalances(wallet), native ? null : deps.tokenUnits(wallet, mint)]);
  const lamports = BigInt(held);
  // Never sell more than the wallet holds now, nor more than FundFlow bought.
  let spotUnits = min(recordedUnits, heldToken ?? lamports);
  if (!native && spotUnits === BigInt(0)) return fail("funds", `This wallet holds no ${symbol} to sell.`);

  const build = (shortfalls: (needed: { lamports: bigint }) => string[]) =>
    buildAtomic({
      wallet,
      table: input.table,
      phoenix: input.phoenix,
      phoenixFirst: true,
      inputMint: mint,
      outputMint: USDC_MINT,
      amountUnits: spotUnits,
      excludeDexes: input.excludeDexes,
      closing: true,
      shortfalls,
      deps,
    });
  let built: AtomicBuild | HedgeFailure;
  if (!native) {
    built = await build(({ lamports: needed }) => unitsShort(lamports, needed, SOL_DECIMALS, "SOL"));
  } else {
    const seen: { needed: bigint | null } = { needed: null };
    const shortfalls = ({ lamports: need }: { lamports: bigint }) => {
      seen.needed = need;
      return unitsShort(lamports, need + spotUnits, SOL_DECIMALS, "SOL");
    };
    built = await build(shortfalls);
    const need = seen.needed;
    if (!built.ok && built.kind === "funds" && need !== null) {
      if (lamports <= need) {
        const short = unitsShort(lamports, need + BigInt(1), SOL_DECIMALS, "SOL");
        return fail("funds", `You need ${short.join(" and ")} to pay the network fee and keep your wallet's minimum balance.`);
      }
      spotUnits = min(recordedUnits, lamports - need);
      built = await build(shortfalls);
    }
  }
  if (!built.ok) return built;
  return {
    ...stepResult(built, built.quotedAt, deps),
    quote: {
      symbol,
      kind: input.kind,
      mint,
      decimals,
      baseUnits: buyBack?.baseUnits ?? "0",
      markPriceUsd: buyBack?.markPriceUsd ?? null,
      priceLimitUsd: buyBack?.priceLimitUsd ?? null,
      withdrawUnits: (buyBack?.withdrawUnits ?? BigInt(0)).toString(),
      tokensInUnits: spotUnits.toString(),
      usdcOutUnits: built.jupiter.outAmount.toString(),
      minUsdcOutUnits: built.jupiter.minOutAmount.toString(),
      route: built.route,
      mismatch: buyBack ? hedgeMismatch({ spotUnits, spotDecimals: decimals, baseUnits: buyBack.baseUnits, multiplier: contractMultiplier(symbol) }) : 0,
      ...transactionQuote(built),
    },
  };
}

/** Withdraws, fee-free, the USDC on Phoenix that none of the wallet's open hedges reserves. */
export async function buildWithdraw(req: { wallet: Address }, deps: HedgeDeps): Promise<StepBuild<WithdrawQuote>> {
  const { wallet } = req;
  const [withdrawUnits, balances] = await Promise.all([deps.idleMarginUnits(wallet), deps.walletBalances(wallet)]);
  const quotedAt = deps.now();
  if (withdrawUnits === null) return fail("unavailable", "Phoenix isn't reporting your margin right now. Try again in a moment.");
  if (withdrawUnits <= BigInt(0)) return fail("unavailable", "There's no idle USDC on Phoenix to withdraw.");
  const instructions = await deps.phoenixWithdrawInstructions({ authority: wallet, withdrawUnits });
  const built = await buildPhoenixStep({
    wallet,
    instructions,
    closing: true,
    shortfalls: ({ lamports }) => unitsShort(BigInt(balances.lamports), lamports, SOL_DECIMALS, "SOL"),
    deps,
  });
  if (!built.ok) return built;
  return { ...stepResult(built, quotedAt, deps), quote: { withdrawUnits: withdrawUnits.toString(), ...transactionQuote(built) } };
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);
