// Recording a landed one-click transaction (POST /api/hedges): read it from
// the chain and Phoenix's record of the fill, never from the request.
import "server-only";

import type { Client } from "@libsql/client";
import { isAddress } from "@solana/kit";
import { z } from "zod";

import {
  findPhoenixFill,
  hedgeCloseFromTransaction,
  hedgeOpenFromTransaction,
  loadHedges,
  migrateHedges,
  saveHedgeClose,
  saveHedgeOpen,
} from "@/lib/hedge-records";
import { fetchJupiterPrices } from "@/lib/jupiter";
import { fetchTraderFills, fundingOfPositionClosedAt } from "@/lib/phoenix-sdk";
import { spotMintFor } from "@/lib/portfolio-data";
import { PlainError, rpcCall } from "@/lib/solana-rpc";

const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

const slotSchema = z.object({ slot: z.number() }).nullable();
const decimalsSchema = z.object({
  value: z.object({ data: z.object({ parsed: z.object({ info: z.object({ decimals: z.number() }) }) }) }).nullable(),
});

async function mintDecimals(mint: string): Promise<number> {
  const { value } = await rpcCall("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }], decimalsSchema);
  if (!value) throw new PlainError("The spot token's mint wasn't found on Solana.");
  return value.data.parsed.info.decimals;
}

/**
 * Records a landed one-click transaction from its signature: an open (Phoenix
 * sold) or a close (Phoenix bought back). "pending" while the RPC or Phoenix's
 * history doesn't show it yet.
 */
export async function recordHedge(db: Client, signature: string): Promise<"opened" | "closed" | "pending"> {
  const transaction = await rpcCall(
    "getTransaction",
    [signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }],
    z.unknown()
  );
  const landed = slotSchema.parse(transaction);
  if (!landed) return "pending";
  const wallet = z.object({ transaction: z.object({ message: z.object({ accountKeys: z.array(z.string()).min(1) }) }) }).parse(transaction)
    .transaction.message.accountKeys[0];
  if (!isAddress(wallet)) throw new PlainError("Not a wallet's transaction.");
  const fill = findPhoenixFill(await fetchTraderFills(wallet), signature);
  if (!fill) return "pending";

  await migrateHedges(db);
  const symbol = fill.symbol.toUpperCase();
  const solPriceUsd = (await fetchJupiterPrices([WRAPPED_SOL_MINT]))[WRAPPED_SOL_MINT] ?? 0;
  if (fill.baseDelta < 0) {
    const mint = await spotMintFor(symbol);
    if (!mint) throw new PlainError(`FundFlow doesn't hedge ${symbol} with a spot token right now.`);
    const open = hedgeOpenFromTransaction({ transaction, fill, spotMint: mint, spotDecimals: await mintDecimals(mint), solPriceUsd });
    await saveHedgeOpen(db, open);
    return "opened";
  }
  const open = (await loadHedges(db, wallet)).open.filter((h) => h.symbol === symbol);
  if (open.length === 0) throw new PlainError(`No open ${symbol} hedge to close in FundFlow's records.`);
  const spotUnits = open.reduce((s, h) => s + BigInt(h.spotUnits), BigInt(0)).toString();
  const close = hedgeCloseFromTransaction({ transaction, fill, spotUnits, realisedFundingUsd: null, solPriceUsd });
  // Phoenix may not have marked the position closed yet; loadPortfolio fills it in later.
  const realisedFundingUsd = await fundingOfPositionClosedAt(wallet, symbol, close.closedAt);
  await saveHedgeClose(db, { ...close, realisedFundingUsd });
  return "closed";
}
