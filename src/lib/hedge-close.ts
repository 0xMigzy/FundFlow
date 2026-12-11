// Closing a one-click hedge in two signatures, each a single-protocol v0
// transaction (src/lib/hedge.ts has the shared checks): first buy the Phoenix
// short back with a reduce-only market order that must fill completely within
// 1% of the mark and withdraw the hedges' margin and result, fee-free
// (buildCloseShort); then sell the coin on Jupiter (buildCloseSpot): what the
// records hold, capped at what the wallet holds now (native SOL: after the
// transaction's own fees and the wallet's minimum). buildWithdraw takes idle
// USDC (margin no open hedge reserves) off Phoenix. Each is sized, funded and
// simulated before the wallet opens; otherwise nothing is signed.
import type { Address } from "@solana/kit";

import {
  buildJupiterStep,
  buildPhoenixStep,
  fail,
  recordedSpotUnits,
  SOL_DECIMALS,
  stepResult,
  transactionQuote,
  unitsShort,
  WRAPPED_SOL_MINT,
  type HedgeDeps,
  type JupiterStep,
  type HedgeFailure,
  type Route,
  type StepBuild,
  type TransactionQuote,
} from "@/lib/hedge";
import { HEDGE_SLIPPAGE_BPS } from "@/lib/hedge-tx";
import { buyPriceLimitUsd, closeWithdrawUsd, sumTokenUnits, usdToUnits } from "@/lib/math";
import { USDC_MINT } from "@/lib/wallet";

const USDC_DECIMALS = 6;

export type CloseShortQuote = TransactionQuote & {
  symbol: string;
  baseUnits: string;
  markPriceUsd: number;
  priceLimitUsd: number;
  withdrawUnits: string;
};

/** Raw amounts as strings so they survive JSON. */
export type CloseSpotQuote = TransactionQuote & {
  symbol: string;
  mint: string;
  decimals: number;
  tokensInUnits: string;
  usdcOutUnits: string;
  minUsdcOutUnits: string;
  route: Route;
};

export type WithdrawQuote = TransactionQuote & { withdrawUnits: string };

/**
 * Buys back the open hedges' short on the market (their recorded size, capped
 * at the Phoenix position: shorts placed on Phoenix directly stay) and
 * withdraws their margin and result (closeWithdrawUsd at the price limit).
 */
export async function buildCloseShort(req: { wallet: Address; symbol: string }, deps: HedgeDeps): Promise<StepBuild<CloseShortQuote>> {
  const { wallet, symbol } = req;
  const { open } = await deps.hedges(wallet, symbol);
  if (open.length === 0) return fail("unavailable", `There's no open ${symbol} hedge to close.`);
  const [position, market, balances] = await Promise.all([deps.position(wallet, symbol), deps.market(symbol), deps.walletBalances(wallet)]);
  const quotedAt = deps.now();
  if (!position || position.size <= 0) {
    return fail("unavailable", `Phoenix shows no ${symbol} short in this wallet, so there's nothing to buy back.`);
  }

  const hedged = open.reduce((s, h) => s + Number(h.shortSize), 0);
  const size = Math.min(hedged, position.size);
  const baseUnits = size.toFixed(Math.max(0, market.lotDecimals));
  const share = Math.min(1, hedged / position.size);
  const priceLimitUsd = buyPriceLimitUsd(market.markPriceUsd, HEDGE_SLIPPAGE_BPS);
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
  const instructions = await deps.phoenixBuyBackInstructions({ authority: wallet, symbol, baseUnits, priceLimitUsd, withdrawUnits });
  const built = await buildPhoenixStep({
    wallet,
    instructions,
    closing: true,
    shortfalls: ({ lamports }) => unitsShort(BigInt(balances.lamports), lamports, SOL_DECIMALS, "SOL"),
    deps,
  });
  if (!built.ok) return built;
  return {
    ...stepResult(built, quotedAt, deps),
    quote: { symbol, baseUnits, markPriceUsd: market.markPriceUsd, priceLimitUsd, withdrawUnits: withdrawUnits.toString(), ...transactionQuote(built) },
  };
}

/**
 * Sells the coin a hedge left in the wallet: the market's records whose short
 * was closed, else its buys that never got a short; their recorded units,
 * capped at what the wallet holds now. `excludeDexes`: Jupiter DEX labels the
 * route must avoid (a pool that failed before).
 */
export async function buildCloseSpot(
  req: { wallet: Address; symbol: string; excludeDexes?: readonly string[] },
  deps: HedgeDeps
): Promise<StepBuild<CloseSpotQuote>> {
  const { wallet, symbol } = req;
  const { closing, spotOnly } = await deps.hedges(wallet, symbol);
  const hedges = closing.length > 0 ? closing : spotOnly;
  if (hedges.length === 0) return fail("unavailable", `There's no ${symbol} from FundFlow left to sell.`);
  const mint = hedges[0].spotMint;
  const decimals = hedges[0].spotDecimals;
  const recordedUnits = recordedSpotUnits(hedges);
  const native = mint === WRAPPED_SOL_MINT;
  const [{ lamports: held }, heldToken] = await Promise.all([deps.walletBalances(wallet), native ? null : deps.tokenUnits(wallet, mint)]);
  const lamports = BigInt(held);
  // Never sell more than the wallet holds now.
  let spotUnits = min(recordedUnits, heldToken ?? lamports);
  if (!native && spotUnits === BigInt(0)) return fail("funds", `This wallet holds no ${symbol} to sell.`);

  const build = (shortfalls: Parameters<typeof buildJupiterStep>[0]["shortfalls"]) =>
    buildJupiterStep({
      wallet,
      inputMint: mint,
      outputMint: USDC_MINT,
      amountUnits: spotUnits,
      excludeDexes: req.excludeDexes,
      closing: true,
      shortfalls,
      deps,
    });
  let built: JupiterStep | HedgeFailure;
  if (!native) {
    built = await build(({ lamports: needed }) => unitsShort(lamports, needed, SOL_DECIMALS, "SOL"));
  } else {
    // Native SOL: the coin sold and the transaction's own lamports (fee, new
    // accounts, the wallet's minimum) come out of one balance. When both don't
    // fit, sell what's left after the transaction's needs, quoted again.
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
      mint,
      decimals,
      tokensInUnits: spotUnits.toString(),
      usdcOutUnits: built.jupiter.outAmount.toString(),
      minUsdcOutUnits: built.jupiter.minOutAmount.toString(),
      route: built.route,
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
