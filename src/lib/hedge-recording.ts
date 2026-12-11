// Recording a landed step of a hedge (POST /api/hedges): read from the chain
// and Phoenix's record of the fill, never from the request beyond which step
// and market it is (and, for the short, the leverage it was built at).
import "server-only";

import type { Client } from "@libsql/client";
import { isAddress } from "@solana/kit";
import { z } from "zod";

import { SOL_DECIMALS, WRAPPED_SOL_MINT } from "@/lib/hedge";
import {
  findPhoenixFill,
  hedgeState,
  loadHedges,
  migrateHedges,
  reservedMarginUnits,
  saveHedgeOpen,
  saveShortClose,
  saveShortOpen,
  saveSpotSale,
  shortCloseFromTransaction,
  shortOpenFromTransaction,
  spotBuyFromTransaction,
  spotOnlyHedge,
  spotSaleFromTransaction,
  withdrawalFromTransaction,
  type HedgeState,
} from "@/lib/hedge-records";
import { fetchJupiterPrices } from "@/lib/jupiter";
import { fetchTraderFills, fundingOfPositionClosedAt } from "@/lib/phoenix-sdk";
import { spotMintFor } from "@/lib/portfolio-data";
import { PlainError, rpcCall } from "@/lib/solana-rpc";

export const RECORD_STEPS = ["openSpot", "openShort", "closeShort", "closeSpot", "withdraw"] as const;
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
 * Records one landed step of the fee payer's hedge on `symbol` (upper case):
 * - openSpot: the buy, as a hedge waiting for its short (spotOnly);
 * - openShort: Phoenix's sell fill opens the wallet's oldest spotOnly hedge on
 *   the market, its margin the short's notional ÷ `leverage` (the deposit when
 *   absent);
 * - closeShort: Phoenix's buy-back fill moves the market's open hedges to closing;
 * - closeSpot: the sale closes the closing hedges, else sells back the spotOnly ones;
 * - withdraw: checks it is the wallet's Phoenix withdrawal; nothing is stored.
 * "pending" while the RPC or Phoenix's history doesn't show it yet.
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
  if (!isAddress(wallet)) throw new PlainError("Not a wallet's transaction.");

  if (step === "withdraw") {
    withdrawalFromTransaction(transaction);
    return "withdrawn";
  }
  await migrateHedges(db);

  if (step === "openSpot") {
    const recorded = await hedgeState(db, signature);
    if (recorded) return recorded;
    const spotMint = await spotMintFor(symbol);
    if (!spotMint) throw new PlainError(`FundFlow doesn't hedge ${symbol} with a spot token right now.`);
    const [spotDecimals, solPrice] = await Promise.all([mintDecimals(spotMint), solPriceUsd()]);
    await saveHedgeOpen(db, spotOnlyHedge(spotBuyFromTransaction(transaction, spotMint, solPrice), { symbol, spotMint, spotDecimals }));
    return "spotOnly";
  }

  if (step === "closeSpot") {
    const hedges = await loadHedges(db, wallet);
    const held = [...hedges.closing, ...hedges.spotOnly].find((h) => h.symbol === symbol);
    if (!held) {
      // Already recorded: its close carries this sale.
      const sold = hedges.closes.find((c) => c.spotSignature === signature);
      if (sold) return sold.signature === signature ? "soldBack" : "closed";
      throw new PlainError(`No ${symbol} waiting to be sold in FundFlow's records.`);
    }
    const sale = spotSaleFromTransaction(transaction, held.spotMint, await solPriceUsd());
    const state = await saveSpotSale(db, sale, symbol);
    if (!state) throw new PlainError(`No ${symbol} waiting to be sold in FundFlow's records.`);
    return state;
  }

  const fill = findPhoenixFill(await fetchTraderFills(wallet), signature);
  if (!fill) return "pending";
  if (fill.symbol.toUpperCase() !== symbol) throw new PlainError(`This transaction traded ${fill.symbol.toUpperCase()} on Phoenix, not ${symbol}.`);
  const solPrice = await solPriceUsd();

  if (step === "openShort") {
    const short = shortOpenFromTransaction({ transaction, fill, solPriceUsd: solPrice });
    const state = await saveShortOpen(db, short, reservedMarginUnits(short, input.leverage));
    if (!state) throw new PlainError(`No ${symbol} bought without its short in FundFlow's records.`);
    return state;
  }

  const short = shortCloseFromTransaction({ transaction, fill, solPriceUsd: solPrice });
  // Phoenix may not have marked the position closed yet; loadPortfolio fills it in later.
  const realisedFundingUsd = await fundingOfPositionClosedAt(wallet, symbol, short.tradedAt);
  const state = await saveShortClose(db, short, realisedFundingUsd);
  if (!state) throw new PlainError(`No open ${symbol} hedge to close in FundFlow's records.`);
  return state;
}
