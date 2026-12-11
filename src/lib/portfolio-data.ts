import "server-only";

import type { Client } from "@libsql/client";
import { isAddress, type Address } from "@solana/kit";
import { z } from "zod";

import {
  loadHedges,
  loadSnapshots,
  migrateHedges,
  saveSnapshot,
  setRealisedFunding,
  walletsWithOpenHedges,
  type HedgeClose,
  type HedgeOpen,
} from "@/lib/hedge-records";
import { getCheckPrices, getSolanaMints } from "@/lib/coingecko";
import { marginKind } from "@/lib/efficient-option";
import { fetchJupiterPrices } from "@/lib/jupiter";
import { getMarketData } from "@/lib/market-data";
import { leverageLimitsFrom } from "@/lib/math";
import { fetchCollateralAssets } from "@/lib/phoenix-collateral";
import {
  fetchFundingHistory,
  fetchTraderState,
  fundingOfPositionClosedAt,
  phoenixLeverageTiers,
  phoenixLotDecimals,
  phoenixMarket,
} from "@/lib/phoenix-sdk";
import { fetchStakePoolRate } from "@/lib/stake-pool";
import { buildPortfolio, type PortfolioView } from "@/lib/portfolio";
import { rpcCall } from "@/lib/solana-rpc";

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
  const marginHedges = [...new Map(records.open.flatMap((h) => (h.margin === "usdc" ? [] : [[h.margin, h] as const]))).values()];
  const [traderState, fundingEvents, lotDecimals, leverageTiers, snapshots, marketData, marks, spotPrices, stakeRates, pegPrices, marginDiscountsBps] =
    await Promise.all([
      fetchTraderState(wallet),
      fetchFundingHistory(wallet),
      phoenixLotDecimals(),
      phoenixLeverageTiers(),
      loadSnapshots(db, wallet),
      getMarketData(),
      Promise.all(symbols.map(async (s) => [s, (await phoenixMarket(s)).markPriceUsd] as const)),
      fetchJupiterPrices(records.open.map((h) => h.spotMint)),
      // A stake pool that doesn't answer leaves staking, delta and the peg out of that card, not the whole page.
      Promise.all(
        marginHedges
          .filter((h) => marginKind(h.margin) === "staked")
          .map(async (h) => [h.margin, await fetchStakePoolRate(h.margin).catch(() => null)] as const)
      ),
      loadPegPrices(marginHedges),
      loadMarginDiscounts(marginHedges),
    ]);
  const maintenanceFractions = Object.fromEntries(
    marks.flatMap(([symbol, markPriceUsd]) => {
      const tiers = leverageTiers[symbol.toUpperCase()];
      const limits = tiers && leverageLimitsFrom({ tiers: tiers.leverageTiers, maintenanceBps: tiers.maintenanceBps, lotDecimals: tiers.lotDecimals, markPriceUsd });
      return limits ? [[symbol, limits.maintenanceFraction]] : [];
    })
  );
  const hourlyRates = Object.fromEntries(
    marketData.markets.filter((m) => m.venue.id === "phoenix").map((m) => [m.symbol.toUpperCase(), m.hourlyRate])
  );
  return buildPortfolio({
    ...records,
    traderState,
    lotDecimals,
    markPrices: Object.fromEntries(marks),
    spotPrices,
    stakeRates: Object.fromEntries(stakeRates.flatMap(([m, rate]) => (rate === null ? [] : [[m, rate]]))),
    pegPrices,
    marginDiscountsBps,
    maintenanceFractions,
    hourlyRates,
    fundingEvents,
    snapshots,
    now: nowSeconds,
  });
}

/** Phoenix's live haircut on each margin token held, for its hedge's leverage; a registry outage leaves leverage out of those cards. */
async function loadMarginDiscounts(hedges: readonly HedgeOpen[]): Promise<Record<string, number>> {
  if (hedges.length === 0) return {};
  try {
    const assets = await fetchCollateralAssets();
    return Object.fromEntries(assets.filter((a) => hedges.some((h) => h.margin === a.symbol)).map((a) => [a.symbol, a.discountBps]));
  } catch (error) {
    console.error("Phoenix collateral registry unavailable:", error instanceof Error ? error.message : error);
    return {};
  }
}

/**
 * CoinGecko's price of each margin token and of the perp's underlying, for the
 * peg check. SOL itself has no peg; a CoinGecko outage leaves the check out.
 */
async function loadPegPrices(hedges: readonly HedgeOpen[]): Promise<Record<string, { tokenUsd: number; underlyingUsd: number }>> {
  if (hedges.length === 0) return {};
  try {
    const [data, mints] = await Promise.all([getMarketData(), getSolanaMints()]);
    const coinByMint = Object.fromEntries(Object.entries(mints).map(([coinId, mint]) => [mint, coinId]));
    const pairs = hedges.flatMap((h) => {
      const market = data.markets.find((m) => m.venue.id === "phoenix" && m.symbol.toUpperCase() === h.symbol);
      const underlyingId = market ? data.spotCoinIds[market.asset.key] : undefined;
      const tokenId = coinByMint[h.spotMint];
      return underlyingId && tokenId && tokenId !== underlyingId ? [{ margin: h.margin, tokenId, underlyingId }] : [];
    });
    if (pairs.length === 0) return {};
    const prices = await getCheckPrices([...new Set(pairs.flatMap((p) => [p.tokenId, p.underlyingId]))]);
    return Object.fromEntries(
      pairs.flatMap((p) => {
        const tokenUsd = prices[p.tokenId];
        const underlyingUsd = prices[p.underlyingId];
        return tokenUsd === undefined || !underlyingUsd ? [] : [[p.margin, { tokenUsd, underlyingUsd }]];
      })
    );
  } catch (error) {
    console.error("Margin peg prices unavailable:", error instanceof Error ? error.message : error);
    return {};
  }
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
