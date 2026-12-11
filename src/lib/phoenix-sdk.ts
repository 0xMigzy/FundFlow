import "server-only";

import { createPhoenixClient, OrderFlags, Side, symbol as phoenixSymbol, type Authority } from "@ellipsis-labs/rise";
import { getBase58Decoder, address, type Address, type Instruction } from "@solana/kit";
import { z } from "zod";

import { isTraderActivated, PHOENIX_API_URL } from "@/lib/phoenix";
import { findClosedPositionFunding } from "@/lib/hedge-records";
import { PlainError } from "@/lib/solana-rpc";

// Phoenix through its Rise SDK (npm @ellipsis-labs/rise 0.14.1, @solana/kit 8):
// https://docs.phoenix.trade/sdk/orders.md, https://docs.phoenix.trade/sdk/collateral.md

// The SDK brands trader authorities as a type only and exports no constructor for it.
const asAuthority = (wallet: Address): Authority => wallet as Authority;

let client: ReturnType<typeof createPhoenixClient> | undefined;

function phoenix() {
  const rpcUrl = process.env.SOLANA_RPC_URL;
  if (!rpcUrl) throw new PlainError("Solana RPC isn't configured.");
  client ??= createPhoenixClient({ apiUrl: PHOENIX_API_URL, rpcUrl, ws: false, exchangeMetadata: { stream: false } });
  return client;
}

async function getJson(path: string): Promise<unknown> {
  const res = await fetch(`${PHOENIX_API_URL}${path}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new PlainError("Phoenix isn't answering right now. Try again in a moment.");
  return res.json();
}

const marketsSchema = z.array(
  z.object({
    symbol: z.string(),
    baseLotsDecimals: z.number().int(),
    takerFee: z.number(),
    leverageTiers: z.array(z.object({ maxLeverage: z.number().positive(), maxSizeBaseLots: z.number() })).default([]),
    riskFactors: z.object({ maintenanceBps: z.number() }).optional(),
  })
);
/** Two minutes, like Earn's rows: leverage tiers and maintenance are read live. */
const MARKETS_TTL_MS = 2 * 60 * 1000;
export type LeverageTier = { maxLeverage: number; maxSizeBaseLots: number };
type MarketInfo = {
  symbol: string;
  lotDecimals: number;
  takerFeeRate: number;
  /** Phoenix's leverage tiers, smallest positions first. */
  leverageTiers: LeverageTier[];
  /** Maintenance margin as a share of initial margin, bps; null when Phoenix doesn't say. */
  maintenanceBps: number | null;
};
let markets: { at: number; bySymbol: Map<string, MarketInfo> } | undefined;

/** Every Phoenix market by upper-case symbol, refreshed every 2 minutes (`fresh`: now). */
async function phoenixMarkets(fresh = false): Promise<Map<string, MarketInfo>> {
  if (fresh || !markets || Date.now() - markets.at > MARKETS_TTL_MS) {
    const list = marketsSchema.parse(await getJson("/exchange/markets"));
    markets = {
      at: Date.now(),
      bySymbol: new Map(
        list.map((m) => [
          m.symbol.toUpperCase(),
          {
            symbol: m.symbol,
            lotDecimals: m.baseLotsDecimals,
            takerFeeRate: m.takerFee,
            leverageTiers: m.leverageTiers,
            maintenanceBps: m.riskFactors?.maintenanceBps ?? null,
          },
        ])
      ),
    };
  }
  return markets.bySymbol;
}

/** Phoenix's own spelling of a market, its lot size and taker fee. CoinGecko upper-cases symbols (Phoenix kBONK is KBONK). */
async function phoenixMarketInfo(symbol: string, fresh = false): Promise<MarketInfo> {
  const info = (await phoenixMarkets(fresh)).get(symbol.toUpperCase());
  if (!info) throw new PlainError(`Phoenix doesn't list ${symbol} right now.`);
  return info;
}

/** Lot decimals by upper-case symbol. */
export async function phoenixLotDecimals(): Promise<Record<string, number>> {
  return Object.fromEntries([...(await phoenixMarkets())].map(([s, m]) => [s, m.lotDecimals]));
}

/** Leverage tiers, maintenance share and lot decimals by upper-case symbol (Phoenix /exchange/markets). */
export async function phoenixLeverageTiers(): Promise<Record<string, Pick<MarketInfo, "lotDecimals" | "leverageTiers" | "maintenanceBps">>> {
  return Object.fromEntries(
    [...(await phoenixMarkets())].map(([s, m]) => [s, { lotDecimals: m.lotDecimals, leverageTiers: m.leverageTiers, maintenanceBps: m.maintenanceBps }])
  );
}

const markPriceSchema = z.object({ markPrice: z.object({ price: z.number().positive() }) });

/** A Phoenix market's mark, lot, taker fee and leverage tiers; `fresh` re-reads the tiers instead of the 2-minute copy. */
export async function phoenixMarket(
  symbol: string,
  { fresh = false }: { fresh?: boolean } = {}
): Promise<{
  markPriceUsd: number;
  lotDecimals: number;
  takerFeeRate: number;
  leverageTiers: LeverageTier[];
  maintenanceBps: number | null;
}> {
  const info = await phoenixMarketInfo(symbol, fresh);
  const { markPrice } = markPriceSchema.parse(await getJson(`/v1/market/${encodeURIComponent(info.symbol)}/mark-price`));
  return {
    markPriceUsd: markPrice.price,
    lotDecimals: info.lotDecimals,
    takerFeeRate: info.takerFeeRate,
    leverageTiers: info.leverageTiers,
    maintenanceBps: info.maintenanceBps,
  };
}

/** Phoenix GET /v1/trader/state/{authority}: positions, funding and margin (raw JSON). */
export const fetchTraderState = (wallet: Address) => getJson(`/v1/trader/state/${wallet}`);
/** The wallet's latest fills, newest first (raw JSON). */
export const fetchTraderFills = (wallet: Address) => getJson(`/v1/trader/${wallet}/trades-history?limit=50`);
/** Funding payments, positive when received (raw JSON). */
export const fetchFundingHistory = (wallet: Address) => getJson(`/v1/trader/${wallet}/funding-history?limit=50`);

/**
 * Funding a position settled over its life, for the position closed at
 * `closedAt` (the closing transaction's block time, which Phoenix reports as
 * the position's closedAt); null until Phoenix has indexed the close.
 */
export async function fundingOfPositionClosedAt(wallet: Address, symbol: string, closedAt: number): Promise<number | null> {
  return findClosedPositionFunding(await getJson(`/v1/users/${wallet}/positions?traderPdaIndex=0`), symbol, closedAt);
}

export async function fetchTraderActivated(wallet: Address): Promise<boolean> {
  return isTraderActivated(await getJson(`/v1/trader/state/${wallet}`));
}

/**
 * Deposit `depositUnits` USDC into the trader's cross-margin account (none at
 * 0: idle USDC on Phoenix already covers the margin), then a market short of
 * `baseUnits`. The SDK's market order requires a full fill (minBaseLotsToFill
 * = size), and `priceLimitUsd` is the lowest fill price, so a short that
 * can't fill completely within the limit fails the transaction.
 */
export async function phoenixShortInstructions(input: {
  authority: Address;
  symbol: string;
  baseUnits: string;
  priceLimitUsd: number;
  depositUnits: bigint;
}): Promise<Instruction[]> {
  const symbol = phoenixSymbol((await phoenixMarketInfo(input.symbol)).symbol);
  const authority = asAuthority(input.authority);
  const sdk = phoenix();
  const orderPacket = await sdk.orderPackets.buildMarketOrderPacket({
    symbol,
    side: Side.Ask,
    baseUnits: input.baseUnits,
    priceLimitUsd: input.priceLimitUsd,
  });
  const [deposit, order] = await Promise.all([
    input.depositUnits > BigInt(0)
      ? sdk.ixs.buildDepositIxs({ authority, traderPdaIndex: 0, traderSubaccountIndex: 0, amount: input.depositUnits })
      : { instructions: [] },
    sdk.ixs.buildPlaceMarketOrder({ authority, symbol, orderPacket, traderPdaIndex: 0, traderSubaccountIndex: 0 }),
  ]);
  return [...deposit.instructions, order];
}

async function buyBackOrder(authority: Authority, symbol: string, baseUnits: string, priceLimitUsd: number): Promise<Instruction> {
  const market = phoenixSymbol((await phoenixMarketInfo(symbol)).symbol);
  const sdk = phoenix();
  const orderPacket = await sdk.orderPackets.buildMarketOrderPacket({
    symbol: market,
    side: Side.Bid,
    baseUnits,
    priceLimitUsd,
    orderFlags: OrderFlags.ReduceOnly,
  });
  return sdk.ixs.buildPlaceMarketOrder({ authority, symbol: market, orderPacket, traderPdaIndex: 0, traderSubaccountIndex: 0 });
}

// USDC withdrawals use Phoenix's WithdrawFunds, not its *WithFee variant: only
// that one charges Phoenix's 0.50 USDC withdrawal fee (simulated side by side
// on 10 Dec 2026; the Phoenix app uses WithdrawFunds).
async function withdrawUsdc(authority: Authority, amount: bigint): Promise<Instruction[]> {
  if (amount <= BigInt(0)) return [];
  return (await phoenix().ixs.buildWithdrawIxs({ authority, amount, traderPdaIndex: 0, traderSubaccountIndex: 0 })).instructions;
}

/**
 * Buy back `baseUnits` of the short (reduce-only, must fill completely at
 * `priceLimitUsd` or better), then withdraw `withdrawUnits` USDC to the wallet.
 */
export async function phoenixCloseInstructions(input: {
  authority: Address;
  symbol: string;
  baseUnits: string;
  priceLimitUsd: number;
  withdrawUnits: bigint;
}): Promise<Instruction[]> {
  const authority = asAuthority(input.authority);
  const [order, withdraw] = await Promise.all([
    buyBackOrder(authority, input.symbol, input.baseUnits, input.priceLimitUsd),
    withdrawUsdc(authority, input.withdrawUnits),
  ]);
  return [order, ...withdraw];
}

/** Withdraw `withdrawUnits` USDC from the trader's cross-margin account to the wallet, fee-free. */
export async function phoenixWithdrawInstructions(input: { authority: Address; withdrawUnits: bigint }): Promise<Instruction[]> {
  return withdrawUsdc(asAuthority(input.authority), input.withdrawUnits);
}

// Two stand-in traders: accounts both of their hedges use are the same for
// everyone (programs' config, vaults, each market's book and spline), so they
// can live in FundFlow's lookup table. Trader PDAs and token accounts differ.
const SAMPLE_AUTHORITIES = [1, 2].map((n) => address(getBase58Decoder().decode(new Uint8Array(32).fill(n))));

/**
 * Every account FundFlow's Phoenix instructions use that doesn't depend on the
 * trader, across all markets: opening (deposit + short) and closing (buy-back
 * + withdrawal, which also covers a withdrawal alone).
 */
export async function phoenixStaticAccounts(): Promise<Address[]> {
  const list = marketsSchema.parse(await getJson("/exchange/markets"));
  const sets: Set<Address>[] = [];
  const programs = new Set<Address>();
  for (const authority of SAMPLE_AUTHORITIES) {
    const keys = new Set<Address>();
    const add = (ixs: readonly Instruction[]) => {
      for (const ix of ixs) {
        programs.add(ix.programAddress);
        for (const a of ix.accounts ?? []) keys.add(a.address);
      }
    };
    for (const m of list) {
      add(await phoenixShortInstructions({ authority, symbol: m.symbol, baseUnits: "1", priceLimitUsd: 1, depositUnits: 1n }));
      add(await phoenixCloseInstructions({ authority, symbol: m.symbol, baseUnits: "1", priceLimitUsd: 1, withdrawUnits: 1n }));
    }
    sets.push(keys);
  }
  // Programs being invoked can't be loaded from a lookup table, so they're left out.
  return [...sets[0]].filter((a) => sets[1].has(a) && !programs.has(a));
}
