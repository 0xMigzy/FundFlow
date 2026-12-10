import "server-only";

import type { Client } from "@libsql/client";
import { isAddress, type Address } from "@solana/kit";
import { z } from "zod";

import { SOL_DECIMALS } from "@/lib/hedge";
import {
  custodyDeposit,
  findPhoenixFill,
  hedgeCloseFromTransaction,
  hedgeOpenFromTransaction,
  loadHedges,
  loadSnapshots,
  migrateHedges,
  saveHedgeClose,
  saveHedgeOpen,
  saveSnapshot,
  setRealisedFunding,
  walletsWithOpenHedges,
  type HedgeClose,
} from "@/lib/hedge-records";
import { fetchJupiterPrices } from "@/lib/jupiter";
import { getMarketData } from "@/lib/market-data";
import { fetchCollateralAssets } from "@/lib/phoenix-collateral";
import {
  fetchFundingHistory,
  fetchTraderFills,
  fetchTraderState,
  fundingOfPositionClosedAt,
  phoenixCustodyOwner,
  phoenixLotDecimals,
  phoenixMarket,
} from "@/lib/phoenix-sdk";
import { fetchStakePoolRate } from "@/lib/stake-pool";
import { buildPortfolio, type PortfolioView } from "@/lib/portfolio";
import { PlainError, rpcCall } from "@/lib/solana-rpc";
import { USDC_DECIMALS, USDC_MINT } from "@/lib/wallet";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const HOUR = 3_600;

const tokenAccountsSchema = z.object({
  value: z.array(z.object({ account: z.object({ data: z.object({ parsed: z.object({ info: z.object({ tokenAmount: z.object({ amount: z.string() }) }) }) }) }) })),
});

/** Raw units of `mint` across the wallet's token accounts. */
export async function tokenUnits(wallet: Address, mint: string): Promise<bigint> {
  const { value } = await rpcCall(
    "getTokenAccountsByOwner",
    [wallet, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }],
    tokenAccountsSchema
  );
  return value.reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount), BigInt(0));
}

/** The Solana token a Phoenix market is hedged with: the scanner's verified spot mint for that market. */
export async function spotMintFor(symbol: string): Promise<string | null> {
  const data = await getMarketData();
  const market = data.markets.find((m) => m.venue.id === "phoenix" && m.symbol.toUpperCase() === symbol.toUpperCase());
  return market ? (data.spotMints[market.asset.key] ?? null) : null;
}

/** Open hedges paired with the wallet's Phoenix account, totals, history and the equity series. */
export async function loadPortfolio(db: Client, wallet: Address, nowSeconds: number): Promise<PortfolioView> {
  await migrateHedges(db);
  const loaded = await loadHedges(db, wallet);
  const records = { ...loaded, closes: await withRealisedFunding(db, loaded.closes) };
  const symbols = [...new Set(records.open.map((h) => h.symbol))];
  const margins = [...new Set(records.open.flatMap((h) => (h.margin === "usdc" ? [] : [h.margin])))];
  const [traderState, fundingEvents, lotDecimals, snapshots, cash, marketData, marks, spotPrices, stakeRates] = await Promise.all([
    fetchTraderState(wallet),
    fetchFundingHistory(wallet),
    phoenixLotDecimals(),
    loadSnapshots(db, wallet),
    tokenUnits(wallet, USDC_MINT),
    getMarketData(),
    Promise.all(symbols.map(async (s) => [s, (await phoenixMarket(s)).markPriceUsd] as const)),
    fetchJupiterPrices(records.open.map((h) => h.spotMint)),
    Promise.all(margins.map(async (m) => [m, await fetchStakePoolRate(m)] as const)),
  ]);
  const hourlyRates = Object.fromEntries(
    marketData.markets.filter((m) => m.venue.id === "phoenix").map((m) => [m.symbol.toUpperCase(), m.hourlyRate])
  );
  return buildPortfolio({
    ...records,
    traderState,
    lotDecimals,
    markPrices: Object.fromEntries(marks),
    spotPrices,
    stakeRates: Object.fromEntries(stakeRates),
    hourlyRates,
    cashUsd: Number(cash) / 10 ** USDC_DECIMALS,
    fundingEvents,
    snapshots,
    now: nowSeconds,
  });
}

/** Closes recorded before Phoenix indexed the closed position get its funding once it has. */
async function withRealisedFunding(db: Client, closes: HedgeClose[]): Promise<HedgeClose[]> {
  return Promise.all(
    closes.map(async (close) => {
      if (close.realisedFundingUsd !== null || !isAddress(close.wallet)) return close;
      const funding = await fundingOfPositionClosedAt(close.wallet, close.symbol, close.closedAt).catch(() => null);
      if (funding === null) return close;
      await setRealisedFunding(db, close.signature, funding);
      return { ...close, realisedFundingUsd: funding };
    })
  );
}

/** Hourly (cron): records the equity of every wallet with an open hedge, for the Portfolio chart. */
export async function snapshotPortfolios(db: Client, nowSeconds: number): Promise<number> {
  await migrateHedges(db);
  const takenAt = Math.floor(nowSeconds / HOUR) * HOUR;
  let saved = 0;
  for (const wallet of await walletsWithOpenHedges(db)) {
    if (!isAddress(wallet)) continue;
    try {
      const { equityUsd } = await loadPortfolio(db, wallet, nowSeconds);
      if (equityUsd !== null) {
        await saveSnapshot(db, wallet, takenAt, equityUsd);
        saved++;
      }
    } catch (error) {
      console.error(`Portfolio snapshot for ${wallet.slice(0, 4)}… failed:`, error instanceof Error ? error.message : error);
    }
  }
  return saved;
}

const slotSchema = z.object({ slot: z.number() }).nullable();
const decimalsSchema = z.object({
  value: z.object({ data: z.object({ parsed: z.object({ info: z.object({ decimals: z.number() }) }) }) }).nullable(),
});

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
  const solPriceUsd = (await fetchJupiterPrices([SOL_MINT]))[SOL_MINT] ?? 0;
  if (fill.baseDelta < 0) {
    // An efficient hedge paid its spot into the trader's Phoenix custody account.
    const custodyOwner = await phoenixCustodyOwner(wallet);
    const deposit = custodyDeposit(transaction, custodyOwner);
    if (deposit) {
      const asset = (await fetchCollateralAssets()).find((a) => a.mint === deposit.mint);
      if (!asset) throw new PlainError("The hedge's margin token isn't in Phoenix's collateral registry.");
      const stakeRate = await fetchStakePoolRate(asset.symbol);
      const efficient = { margin: asset.symbol, custodyOwner, stakeRate };
      await saveHedgeOpen(db, hedgeOpenFromTransaction({ transaction, fill, spotMint: deposit.mint, spotDecimals: asset.decimals, solPriceUsd, efficient }));
      return "opened";
    }
    const mint = await spotMintFor(symbol);
    if (!mint) throw new PlainError(`FundFlow doesn't hedge ${symbol} with a spot token right now.`);
    const { value } = await rpcCall("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }], decimalsSchema);
    const spotDecimals = mint === SOL_MINT ? SOL_DECIMALS : value?.data.parsed.info.decimals;
    if (spotDecimals === undefined) throw new PlainError("The spot token's mint wasn't found on Solana.");
    await saveHedgeOpen(db, hedgeOpenFromTransaction({ transaction, fill, spotMint: mint, spotDecimals, solPriceUsd }));
    return "opened";
  }
  const open = (await loadHedges(db, wallet)).open.filter((h) => h.symbol === symbol);
  if (open.length === 0) throw new PlainError(`No open ${symbol} hedge to close in FundFlow's records.`);
  const spotUnits = open.reduce((s, h) => s + BigInt(h.spotUnits), BigInt(0)).toString();
  const efficient = open[0].margin !== "usdc";
  const close = hedgeCloseFromTransaction({ transaction, fill, spotUnits, realisedFundingUsd: null, solPriceUsd, efficient });
  // Phoenix may not have marked the position closed yet; loadPortfolio fills it in later.
  const realisedFundingUsd = await fundingOfPositionClosedAt(wallet, symbol, close.closedAt);
  await saveHedgeClose(db, { ...close, realisedFundingUsd });
  return "closed";
}
