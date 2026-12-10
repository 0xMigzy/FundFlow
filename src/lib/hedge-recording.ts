// Recording a landed one-click transaction (POST /api/hedges): read it from
// the chain and Phoenix's record of the fill, never from the request.
import "server-only";

import type { Client } from "@libsql/client";
import { isAddress, type Address } from "@solana/kit";
import { z } from "zod";

import { WRAPPED_SOL_MINT } from "@/lib/efficient-hedge";
import { SOL_DECIMALS } from "@/lib/hedge";
import { serverHoldHedgeDeps } from "@/lib/hedge-deps";
import {
  findPhoenixFill,
  hedgeCloseFromTransaction,
  hedgeOpenFromTransaction,
  loadHedges,
  migrateHedges,
  openedSpot,
  saveHedgeClose,
  saveHedgeOpen,
  swapsOnJupiter,
  type OpenedSpot,
} from "@/lib/hedge-records";
import { fetchJupiterPrices } from "@/lib/jupiter";
import { heldUiAmount, sumTokenUnits, valueUsd } from "@/lib/math";
import { fetchCollateralAssets } from "@/lib/phoenix-collateral";
import { fetchTraderFills, fundingOfPositionClosedAt, phoenixCustodyOwner, phoenixTraderAccount } from "@/lib/phoenix-sdk";
import { spotMintFor } from "@/lib/portfolio-data";
import { PlainError, rpcCall } from "@/lib/solana-rpc";
import { fetchStakePoolRate } from "@/lib/stake-pool";

const slotSchema = z.object({ slot: z.number() }).nullable();
const decimalsSchema = z.object({
  value: z.object({ data: z.object({ parsed: z.object({ info: z.object({ decimals: z.number() }) }) }) }).nullable(),
});

async function mintDecimals(mint: string): Promise<number> {
  if (mint === WRAPPED_SOL_MINT) return SOL_DECIMALS;
  const { value } = await rpcCall("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }], decimalsSchema);
  if (!value) throw new PlainError("The spot token's mint wasn't found on Solana.");
  return value.data.parsed.info.decimals;
}

/** The spot leg's mint and decimals, and the margin token (with its stake-pool rate now) when Phoenix holds it. */
async function spotOf(opened: OpenedSpot, symbol: string) {
  if (opened.via === "custody" || opened.via === "native") {
    const assets = await fetchCollateralAssets();
    const asset = assets.find((a) => (opened.via === "native" ? a.mint === null : a.mint === opened.mint));
    if (!asset) throw new PlainError("The hedge's margin token isn't in Phoenix's collateral registry.");
    // Liquid staking tokens (priced by their own oracle) convert to SOL at their stake pool's rate.
    const stakeRate = asset.oracle ? await fetchStakePoolRate(asset.symbol) : null;
    return { mint: asset.mint ?? WRAPPED_SOL_MINT, decimals: asset.decimals, marginToken: { symbol: asset.symbol, stakeRate } };
  }
  const mint = opened.via === "memo" ? opened.mint : await spotMintFor(symbol);
  if (!mint) throw new PlainError(`FundFlow doesn't hedge ${symbol} with a spot token right now.`);
  return { mint, decimals: await mintDecimals(mint), marginToken: undefined };
}

/** Held tokens' value now (just after the hedge landed): Jupiter's price × their UI amount (xStocks' scaled amount included). */
async function heldValueUsd(wallet: Address, mint: string, units: bigint, decimals: number, kept: boolean): Promise<number> {
  const deps = serverHoldHedgeDeps();
  const priceUsd = (await fetchJupiterPrices([mint]))[mint];
  if (priceUsd === undefined) throw new PlainError("Jupiter has no price for the held tokens right now.");
  // Kept tokens are still in the wallet, so its balance gives their UI scale; margin tokens are plain SPL amounts.
  const ui = kept ? heldUiAmount(units, (await deps.heldToken(wallet, mint)).uiPerUnit) : sumTokenUnits([units.toString()], decimals);
  return valueUsd(ui, priceUsd);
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
    const [custodyOwner, traderAccount] = await Promise.all([phoenixCustodyOwner(wallet), phoenixTraderAccount(wallet)]);
    const opened = openedSpot(transaction, { custodyOwner, traderAccount });
    const spot = await spotOf(opened, symbol);
    const held = !swapsOnJupiter(transaction);
    const open = hedgeOpenFromTransaction({
      transaction,
      fill,
      spotMint: spot.mint,
      spotDecimals: spot.decimals,
      solPriceUsd,
      opened,
      marginToken: spot.marginToken,
      heldValueUsd: held ? await heldValueUsd(wallet, spot.mint, opened.units, spot.decimals, opened.via === "memo") : undefined,
    });
    await saveHedgeOpen(db, open);
    return "opened";
  }
  const open = (await loadHedges(db, wallet)).open.filter((h) => h.symbol === symbol);
  if (open.length === 0) throw new PlainError(`No open ${symbol} hedge to close in FundFlow's records.`);
  const spotUnits = open.reduce((s, h) => s + BigInt(h.spotUnits), BigInt(0)).toString();
  // A close that withdraws a margin token shows its USDC withdrawal in the wallet's balance, not in Phoenix's logs.
  const fromBalances = open[0].margin !== "usdc";
  const close = hedgeCloseFromTransaction({ transaction, fill, spotUnits, realisedFundingUsd: null, solPriceUsd, fromBalances });
  // Phoenix may not have marked the position closed yet; loadPortfolio fills it in later.
  const realisedFundingUsd = await fundingOfPositionClosedAt(wallet, symbol, close.closedAt);
  await saveHedgeClose(db, { ...close, realisedFundingUsd });
  return "closed";
}
