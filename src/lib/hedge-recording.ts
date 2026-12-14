// Recording a landed hedge transaction (POST /api/hedges): read from the chain
// and Phoenix's record of the fill, never from the request beyond what it does
// and which market it is (and, for an open, the leverage it was built at).
import "server-only";

import type { Client } from "@libsql/client";
import { isAddress, type Address } from "@solana/kit";
import { z } from "zod";

import { SOL_DECIMALS, WRAPPED_SOL_MINT } from "@/lib/hedge";
import {
  atomicHedgeClose,
  atomicHedgeOpen,
  findPhoenixFill,
  hedgeState,
  loadHedges,
  migrateHedges,
  saveHedgeClose,
  saveHedgeOpen,
  saveSpotSale,
  spotSaleFromTransaction,
  withdrawalFromTransaction,
  type HedgeState,
} from "@/lib/hedge-records";
import { fetchJupiterPrices } from "@/lib/jupiter";
import { fetchTraderFills, fundingOfPositionClosedAt } from "@/lib/phoenix-sdk";
import { spotMintFor } from "@/lib/portfolio-data";
import { PlainError, rpcCall } from "@/lib/solana-rpc";

export const RECORD_STEPS = ["open", "close", "withdraw"] as const;
export type RecordStep = (typeof RECORD_STEPS)[number];

const decimalsSchema = z.object({
  value: z.object({ data: z.object({ parsed: z.object({ info: z.object({ decimals: z.number() }) }) }) }).nullable(),
});

async function mintDecimals(mint: string): Promise<number> {
  if (mint === WRAPPED_SOL_MINT) return SOL_DECIMALS;
  const { value } = await rpcCall("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }], decimalsSchema);
  if (!value) throw new PlainError("The spot token's mint wasn't found on Solana.");
  return value.data.parsed.info.decimals;
}

const landedSchema = z.object({ transaction: z.object({ message: z.object({ accountKeys: z.array(z.string()).min(1) }) }) }).nullable();

const solPriceUsd = async () => (await fetchJupiterPrices([WRAPPED_SOL_MINT]))[WRAPPED_SOL_MINT] ?? 0;

/**
 * Records one landed transaction of the fee payer on `symbol` (upper case):
 * - open: the swap's coins and Phoenix's sell fill, one signature, as an open
 *   hedge, its margin the short's notional ÷ `leverage` (the deposit when absent);
 * - close: Phoenix's buy-back fill, the withdrawal and the sale close the
 *   market's open hedges; with none open, a sale alone closes what earlier
 *   two-signature records left without a short;
 * - withdraw: checks it is the wallet's Phoenix withdrawal; nothing is stored.
 * Saved again, the same signature changes nothing. "pending" while the RPC or
 * Phoenix's history doesn't show it yet.
 */
export async function recordHedgeStep(
  db: Client,
  input: { signature: string; step: RecordStep; symbol: string; leverage: number | null }
): Promise<HedgeState | "withdrawn" | "pending"> {
  const { signature, step, symbol } = input;
  const transaction = await rpcCall(
    "getTransaction",
    [signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }],
    z.unknown()
  );
  const landed = landedSchema.parse(transaction);
  if (!landed) return "pending";
  const wallet = landed.transaction.message.accountKeys[0];
  if (!isAddress(wallet)) throw new PlainError("This transaction wasn't signed by a wallet.");

  if (step === "withdraw") {
    withdrawalFromTransaction(transaction);
    return "withdrawn";
  }
  await migrateHedges(db);

  if (step === "open") {
    const recorded = await hedgeState(db, signature);
    if (recorded) return recorded;
    const spotMint = await spotMintFor(symbol);
    if (!spotMint) throw new PlainError(`FundFlow doesn't hedge ${symbol} with a spot token right now.`);
    const fill = await phoenixFill(wallet, signature, symbol);
    if (!fill) return "pending";
    const [spotDecimals, solPrice] = await Promise.all([mintDecimals(spotMint), solPriceUsd()]);
    await saveHedgeOpen(db, atomicHedgeOpen({ transaction, fill, solPriceUsd: solPrice, spot: { symbol, spotMint, spotDecimals }, leverage: input.leverage }));
    return "open";
  }

  const hedges = await loadHedges(db, wallet);
  const open = hedges.open.filter((h) => h.symbol === symbol);
  const done = hedges.closes.find((c) => c.signature === signature || c.spotSignature === signature);
  if (done) return done.shortSize === "0" ? "soldBack" : "closed";
  if (open.length === 0) {
    // A sale alone: what an earlier two-signature hedge left without its short.
    const held = [...hedges.closing, ...hedges.spotOnly].find((h) => h.symbol === symbol);
    if (!held) throw new PlainError(`FundFlow has no record of an open ${symbol} hedge to close.`);
    const state = await saveSpotSale(db, spotSaleFromTransaction(transaction, held.spotMint, await solPriceUsd()), symbol);
    if (!state) throw new PlainError(`FundFlow has no record of ${symbol} waiting to be sold.`);
    return state;
  }
  const fill = await phoenixFill(wallet, signature, symbol);
  if (!fill) return "pending";
  const close = atomicHedgeClose({ transaction, fill, solPriceUsd: await solPriceUsd(), spotMint: open[0].spotMint });
  // Phoenix may not have marked the position closed yet; loadPortfolio fills it in later.
  const realisedFundingUsd = await fundingOfPositionClosedAt(wallet, symbol, close.short.tradedAt);
  const state = await saveHedgeClose(db, close, realisedFundingUsd);
  if (!state) throw new PlainError(`FundFlow has no record of an open ${symbol} hedge to close.`);
  return state;
}

/** Phoenix's fill for `signature` on `symbol`; null until Phoenix's history shows it. */
async function phoenixFill(wallet: Address, signature: string, symbol: string) {
  const fill = findPhoenixFill(await fetchTraderFills(wallet), signature);
  if (fill && fill.symbol.toUpperCase() !== symbol) throw new PlainError(`This transaction traded ${fill.symbol.toUpperCase()} on Phoenix, not ${symbol}.`);
  return fill;
}
