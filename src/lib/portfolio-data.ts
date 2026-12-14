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
} from "@/lib/hedge-records";
import { fetchJupiterPrices } from "@/lib/jupiter";
import { getMarketData } from "@/lib/market-data";
import { leverageLimitsFrom } from "@/lib/math";
import {
  fetchFundingHistory,
  fetchTraderState,
  fundingOfPositionClosedAt,
  phoenixLeverageTiers,
  phoenixLotDecimals,
  phoenixMarket,
} from "@/lib/phoenix-sdk";
import {
  buildPortfolio,
  type ClosedPosition,
  type HedgeCard,
  type HistoryRow,
  type PortfolioView,
  type UnhedgedSpot,
} from "@/lib/portfolio";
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

/** A row with its market's coin logo from CoinGecko; null when CoinGecko has none for it. */
export type WithLogo<T> = T & { logoUrl: string | null };

/** /api/portfolio's body: the portfolio with each position (open and closed), unhedged token and history row's logo. */
export type PortfolioPayload = Omit<PortfolioView, "cards" | "closedPositions" | "unhedged" | "history"> & {
  cards: WithLogo<HedgeCard>[];
  closedPositions: WithLogo<ClosedPosition>[];
  unhedged: WithLogo<UnhedgedSpot>[];
  history: WithLogo<HistoryRow>[];
};

/** Hedges paired with the wallet's Phoenix account, spot held without a short, idle margin, totals, history and the equity series. */
export async function loadPortfolio(db: Client, wallet: Address, nowSeconds: number): Promise<PortfolioPayload> {
  await migrateHedges(db);
  const loaded = await loadHedges(db, wallet);
  const records = { ...loaded, closes: await withRealisedFunding(db, loaded.closes) };
  const symbols = [...new Set(records.open.map((h) => h.symbol))];
  const held = [...records.open, ...records.spotOnly, ...records.closing];
  const [traderState, fundingEvents, lotDecimals, leverageTiers, snapshots, marketData, marks, spotPrices] = await Promise.all([
    fetchTraderState(wallet),
    fetchFundingHistory(wallet),
    phoenixLotDecimals(),
    phoenixLeverageTiers(),
    loadSnapshots(db, wallet),
    getMarketData(),
    Promise.all(symbols.map(async (s) => [s, (await phoenixMarket(s)).markPriceUsd] as const)),
    fetchJupiterPrices([...new Set(held.map((h) => h.spotMint))]),
  ]);
  const maintenanceFractions = Object.fromEntries(
    marks.flatMap(([symbol, markPriceUsd]) => {
      const tiers = leverageTiers[symbol.toUpperCase()];
      const limits = tiers && leverageLimitsFrom({ tiers: tiers.leverageTiers, maintenanceBps: tiers.maintenanceBps, lotDecimals: tiers.lotDecimals, markPriceUsd });
      return limits ? [[symbol, limits.maintenanceFraction]] : [];
    })
  );
  const phoenixMarkets = marketData.markets.filter((m) => m.venue.id === "phoenix");
  const hourlyRates = Object.fromEntries(phoenixMarkets.map((m) => [m.symbol.toUpperCase(), m.hourlyRate]));
  const logos = new Map(phoenixMarkets.map((m) => [m.symbol.toUpperCase(), m.asset.image]));
  const withLogo = <T extends { symbol: string }>(row: T): WithLogo<T> => ({ ...row, logoUrl: logos.get(row.symbol.toUpperCase()) || null });
  const view = buildPortfolio({
    ...records,
    traderState,
    lotDecimals,
    markPrices: Object.fromEntries(marks),
    spotPrices,
    maintenanceFractions,
    hourlyRates,
    fundingEvents,
    snapshots,
    now: nowSeconds,
  });
  return {
    ...view,
    cards: view.cards.map(withLogo),
    closedPositions: view.closedPositions.map(withLogo),
    unhedged: view.unhedged.map(withLogo),
    history: view.history.map(withLogo),
  };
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

/** Hourly (cron): records the equity of every wallet holding a hedge or spot bought through FundFlow, for the Portfolio chart. */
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
