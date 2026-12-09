import "server-only";

import { createPhoenixClient, Side, symbol as phoenixSymbol, type Authority } from "@ellipsis-labs/rise";
import { getBase58Decoder, address, type Address, type Instruction } from "@solana/kit";
import { z } from "zod";

import { isTraderActivated, PHOENIX_API_URL } from "@/lib/phoenix";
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

const marketsSchema = z.array(z.object({ symbol: z.string(), baseLotsDecimals: z.number().int() }));
const MARKETS_TTL_MS = 60 * 60 * 1000;
let markets: { at: number; bySymbol: Map<string, { symbol: string; lotDecimals: number }> } | undefined;

/** Phoenix's own spelling of a market and its lot size. CoinGecko upper-cases symbols (Phoenix kBONK is KBONK). */
async function phoenixMarketInfo(symbol: string): Promise<{ symbol: string; lotDecimals: number }> {
  if (!markets || Date.now() - markets.at > MARKETS_TTL_MS) {
    const list = marketsSchema.parse(await getJson("/exchange/markets"));
    markets = {
      at: Date.now(),
      bySymbol: new Map(list.map((m) => [m.symbol.toUpperCase(), { symbol: m.symbol, lotDecimals: m.baseLotsDecimals }])),
    };
  }
  const info = markets.bySymbol.get(symbol.toUpperCase());
  if (!info) throw new PlainError(`Phoenix doesn't list ${symbol} right now.`);
  return info;
}

const markPriceSchema = z.object({ markPrice: z.object({ price: z.number().positive() }) });

export async function phoenixMarket(symbol: string): Promise<{ markPriceUsd: number; lotDecimals: number }> {
  const info = await phoenixMarketInfo(symbol);
  const { markPrice } = markPriceSchema.parse(await getJson(`/v1/market/${encodeURIComponent(info.symbol)}/mark-price`));
  return { markPriceUsd: markPrice.price, lotDecimals: info.lotDecimals };
}

export async function fetchTraderActivated(wallet: Address): Promise<boolean> {
  return isTraderActivated(await getJson(`/v1/trader/state/${wallet}`));
}

/**
 * Deposit `depositUnits` USDC into the trader's cross-margin account, then a
 * market short of `baseUnits`. The SDK's market order requires a full fill
 * (minBaseLotsToFill = size), and `priceLimitUsd` is the lowest fill price, so
 * a short that can't fill completely within the limit fails the transaction.
 */
export async function phoenixHedgeInstructions(input: {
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
    sdk.ixs.buildDepositIxs({ authority, traderPdaIndex: 0, traderSubaccountIndex: 0, amount: input.depositUnits }),
    sdk.ixs.buildPlaceMarketOrder({ authority, symbol, orderPacket, traderPdaIndex: 0, traderSubaccountIndex: 0 }),
  ]);
  return [...deposit.instructions, order];
}

// Two stand-in traders: accounts both of their hedges use are the same for
// everyone (programs' config, vaults, each market's book and spline), so they
// can live in FundFlow's lookup table. Trader PDAs and token accounts differ.
const SAMPLE_AUTHORITIES = [1, 2].map((n) => address(getBase58Decoder().decode(new Uint8Array(32).fill(n))));

/** Every account a Phoenix deposit + short uses that doesn't depend on the trader, across all markets. */
export async function phoenixStaticAccounts(): Promise<Address[]> {
  const list = marketsSchema.parse(await getJson("/exchange/markets"));
  const sets: Set<Address>[] = [];
  const programs = new Set<Address>();
  for (const authority of SAMPLE_AUTHORITIES) {
    const keys = new Set<Address>();
    for (const m of list) {
      for (const ix of await phoenixHedgeInstructions({ authority, symbol: m.symbol, baseUnits: "1", priceLimitUsd: 1, depositUnits: 1n })) {
        programs.add(ix.programAddress);
        for (const a of ix.accounts ?? []) keys.add(a.address);
      }
    }
    sets.push(keys);
  }
  // Programs being invoked can't be loaded from a lookup table, so they're left out.
  return [...sets[0]].filter((a) => sets[1].has(a) && !programs.has(a));
}
