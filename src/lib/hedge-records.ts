// One-click hedges in Turso: each open (table hedges) and close (hedge_closes),
// read from the landed transaction and Phoenix's record of the fill, plus
// hourly equity snapshots for the Portfolio chart (portfolio_snapshots).
import type { Client } from "@libsql/client";
import { getBase58Encoder } from "@solana/kit";
import { z } from "zod";

import type { HedgeMargin } from "@/lib/efficient-hedge-config";
import { lamportsToSol, usdToUnits } from "@/lib/math";
import { USDC_MINT } from "@/lib/wallet";

const JUPITER_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const USDC_DECIMALS = 6;

/** "bought": the spot was bought on Jupiter in the hedge's transaction. "held": tokens the wallet already held. */
export type HedgeOrigin = "bought" | "held";

export type HedgeOpen = {
  signature: string;
  wallet: string;
  /** Phoenix market, as CoinGecko writes it (upper case). */
  symbol: string;
  /** "usdc" for a standard hedge; for an efficient one the margin token (the spot leg, held as Phoenix margin). */
  margin: HedgeMargin;
  origin: HedgeOrigin;
  spotMint: string;
  spotDecimals: number;
  /** Spot tokens, raw units: bought, or held; a margin token's are what reached Phoenix. */
  spotUnits: string;
  /** USDC paid for them, raw units; held tokens' value when hedged. */
  spotCostUnits: string;
  /** USDC deposited on Phoenix as margin, raw units (an efficient hedge's haircut top-up). */
  marginUnits: string;
  /** Short size in base units ("0.16"). */
  shortSize: string;
  shortEntryUsd: number;
  /** Phoenix taker fee plus the network fee in dollars at the time. */
  feesUsd: number;
  networkFeeLamports: number;
  /** Unix seconds. */
  openedAt: number;
  /** Efficient hedges with a liquid staking token: underlying per token from its stake pool when recorded; null otherwise. */
  stakeRate: number | null;
};

export type HedgeClose = {
  signature: string;
  wallet: string;
  symbol: string;
  closedAt: number;
  spotUnits: string;
  /** USDC the spot sale returned, raw units. */
  spotProceedsUnits: string;
  /** USDC withdrawn from Phoenix, raw units. */
  withdrawnUnits: string;
  shortSize: string;
  shortExitUsd: number;
  feesUsd: number;
  networkFeeLamports: number;
  /** Funding the Phoenix position settled over its life; null when the position stayed open. */
  realisedFundingUsd: number | null;
};

export type ClosedHedge = HedgeOpen & { closeSignature: string };

// ---------------------------------------------------------------------------
// Reading the chain and Phoenix

/** A Phoenix fill (GET /v1/trader/{authority}/trades-history): negative baseDelta is a sell. */
export type PhoenixFill = { signature: string; symbol: string; baseDelta: number; priceUsd: number; feesUsd: number };

const fillsSchema = z.object({
  data: z.array(
    z.object({
      signature: z.string(),
      marketSymbol: z.string(),
      baseLotsDelta: z.string(),
      price: z.string(),
      fees: z.string(),
    })
  ),
});

export function findPhoenixFill(json: unknown, signature: string): PhoenixFill | null {
  const fills = fillsSchema.parse(json).data.filter((f) => f.signature === signature);
  if (fills.length === 0) return null;
  // A market order can fill in several pieces; Phoenix records each.
  const baseDelta = fills.reduce((s, f) => s + Number(f.baseLotsDelta), 0);
  const notional = fills.reduce((s, f) => s + Math.abs(Number(f.baseLotsDelta)) * Number(f.price), 0);
  return {
    signature,
    symbol: fills[0].marketSymbol,
    baseDelta,
    priceUsd: notional / Math.abs(baseDelta),
    feesUsd: fills.reduce((s, f) => s + Number(f.fees), 0),
  };
}

// getTransaction (encoding json, v0).
const transactionSchema = z.object({
  blockTime: z.number(),
  meta: z.object({
    err: z.unknown(),
    fee: z.number(),
    logMessages: z.array(z.string()),
    preTokenBalances: z.array(z.object({ mint: z.string(), owner: z.string().optional(), uiTokenAmount: z.object({ amount: z.string() }) })).optional(),
    postTokenBalances: z.array(z.object({ mint: z.string(), owner: z.string().optional(), uiTokenAmount: z.object({ amount: z.string() }) })).optional(),
  }),
  transaction: z.object({
    signatures: z.array(z.string()).min(1),
    message: z.object({
      accountKeys: z.array(z.string()).min(1),
      instructions: z.array(z.object({ programIdIndex: z.number(), accounts: z.array(z.number()), data: z.string() })).default([]),
    }),
  }),
});

function parseLanded(json: unknown) {
  const tx = transactionSchema.parse(json);
  if (tx.meta.err !== null && tx.meta.err !== undefined) throw new Error("The transaction failed on-chain; nothing changed.");
  return tx;
}

const jupiterReturn = (logs: readonly string[]) => logs.findLast((l) => l.startsWith(`Program return: ${JUPITER_PROGRAM} `));

/** Whether the landed transaction swapped on Jupiter: an open without a swap hedged tokens the wallet already held. */
export function swapsOnJupiter(transaction: unknown): boolean {
  return jupiterReturn(parseLanded(transaction).meta.logMessages) !== undefined;
}

/** Jupiter's swap returns the output amount (u64, little endian) as return data. */
function jupiterOutUnits(logs: readonly string[]): bigint {
  const line = jupiterReturn(logs);
  if (!line) throw new Error("The transaction has no Jupiter swap.");
  return Buffer.from(line.split(" ").at(-1)!, "base64").readBigUInt64LE(0);
}

const sumMatches = (logs: readonly string[], pattern: RegExp) =>
  logs.reduce((sum, l) => sum + BigInt(pattern.exec(l)?.[1] ?? 0), BigInt(0));

const tokenUnits = (balances: { mint: string; owner?: string; uiTokenAmount: { amount: string } }[] | undefined, owner: string, mint: string) =>
  (balances ?? []).filter((b) => b.owner === owner && b.mint === mint).reduce((s, b) => s + BigInt(b.uiTokenAmount.amount), BigInt(0));

const feesUsd = (fill: PhoenixFill, lamports: number, solPriceUsd: number) => fill.feesUsd + lamportsToSol(lamports) * solPriceUsd;

/** Where a landed open put its spot leg, read from the chain. */
export type OpenedSpot =
  /** Bought on Jupiter into the wallet (standard hedge). */
  | { via: "swap"; units: bigint }
  /** An SPL margin token paid into the trader's Phoenix custody account. */
  | { via: "custody"; mint: string; units: bigint }
  /** Native SOL moved to the Phoenix trader account. */
  | { via: "native"; units: bigint }
  /** Held tokens kept in the wallet, named by FundFlow's memo. */
  | { via: "memo"; mint: string; units: bigint };

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const HOLD_MEMO = /^Program log: Memo \(len \d+\): "fundflow:hold (\w+) (\d+)"$/;

/**
 * Where an open's spot went: a token balance owned by `custodyOwner` (the
 * trader's Phoenix wallet PDA) that grew, a System transfer to
 * `traderAccount`, FundFlow's hold memo, or else Jupiter's output.
 */
export function openedSpot(transaction: unknown, accounts: { custodyOwner: string; traderAccount: string }): OpenedSpot {
  const tx = parseLanded(transaction);
  const { postTokenBalances, preTokenBalances, logMessages } = tx.meta;
  for (const mint of new Set((postTokenBalances ?? []).filter((b) => b.owner === accounts.custodyOwner).map((b) => b.mint))) {
    const units = tokenUnits(postTokenBalances, accounts.custodyOwner, mint) - tokenUnits(preTokenBalances, accounts.custodyOwner, mint);
    if (units > BigInt(0)) return { via: "custody", mint, units };
  }
  const keys = tx.transaction.message.accountKeys;
  let lamports = BigInt(0);
  for (const ix of tx.transaction.message.instructions) {
    const data = getBase58Encoder().encode(ix.data);
    // System Program Transfer: u32 2, then u64 lamports.
    if (keys[ix.programIdIndex] !== SYSTEM_PROGRAM || data.length !== 12 || data[0] !== 2) continue;
    if (keys[ix.accounts[1]] === accounts.traderAccount) lamports += Buffer.from(data).readBigUInt64LE(4);
  }
  if (lamports > BigInt(0)) return { via: "native", units: lamports };
  const memo = logMessages.map((l) => HOLD_MEMO.exec(l)).find((m) => m !== null);
  if (memo) return { via: "memo", mint: memo[1], units: BigInt(memo[2]) };
  return { via: "swap", units: jupiterOutUnits(logMessages) };
}

/**
 * The hedge a landed one-click open recorded: the spot from `opened`, the
 * USDC margin from Phoenix's deposit log, the short from Phoenix's fill.
 * Bought spot costs the USDC the wallet spent beyond the margin (native SOL:
 * the share of the swap that reached Phoenix); held tokens (no swap in the
 * transaction) cost their value when hedged, `heldValueUsd`.
 */
export function hedgeOpenFromTransaction(input: {
  transaction: unknown;
  fill: PhoenixFill;
  spotMint: string;
  spotDecimals: number;
  solPriceUsd: number;
  opened: OpenedSpot;
  /** Margin token and its stake-pool rate now (null for tokens that don't stake); absent for USDC margin. */
  marginToken?: { symbol: string; stakeRate: number | null };
  heldValueUsd?: number;
}): HedgeOpen {
  const tx = parseLanded(input.transaction);
  const wallet = tx.transaction.message.accountKeys[0];
  const { opened, marginToken } = input;
  const held = jupiterReturn(tx.meta.logMessages) === undefined;
  const margin = sumMatches(tx.meta.logMessages, /^Program log: Transferring (\d+) tokens to global vault$/);
  let spotCost: bigint;
  if (held) {
    if (input.heldValueUsd === undefined) throw new Error("A hedge of held tokens needs their value when hedged.");
    spotCost = usdToUnits(input.heldValueUsd, USDC_DECIMALS);
  } else {
    const swapCost = tokenUnits(tx.meta.preTokenBalances, wallet, USDC_MINT) - tokenUnits(tx.meta.postTokenBalances, wallet, USDC_MINT) - margin;
    spotCost = opened.via === "native" ? (swapCost * opened.units) / jupiterOutUnits(tx.meta.logMessages) : swapCost;
  }
  return {
    signature: tx.transaction.signatures[0],
    wallet,
    symbol: input.fill.symbol.toUpperCase(),
    margin: marginToken?.symbol ?? "usdc",
    origin: held ? "held" : "bought",
    spotMint: input.spotMint,
    spotDecimals: input.spotDecimals,
    spotUnits: opened.units.toString(),
    spotCostUnits: spotCost.toString(),
    marginUnits: margin.toString(),
    shortSize: String(Math.abs(input.fill.baseDelta)),
    shortEntryUsd: input.fill.priceUsd,
    feesUsd: feesUsd(input.fill, tx.meta.fee, input.solPriceUsd),
    networkFeeLamports: tx.meta.fee,
    openedAt: tx.blockTime,
    stakeRate: marginToken?.stakeRate ?? null,
  };
}

/**
 * The close of a hedge: USDC from selling the spot (Jupiter's output; none
 * when held tokens go back to the wallet), USDC withdrawn from Phoenix, and
 * the buy-back fill. A close that also withdraws a margin token
 * (`fromBalances`) reads its USDC withdrawal from what the wallet's USDC grew
 * by beyond the sale.
 */
export function hedgeCloseFromTransaction(input: {
  transaction: unknown;
  fill: PhoenixFill;
  spotUnits: string;
  realisedFundingUsd: number | null;
  solPriceUsd: number;
  fromBalances?: boolean;
}): HedgeClose {
  const tx = parseLanded(input.transaction);
  const wallet = tx.transaction.message.accountKeys[0];
  const proceeds = jupiterReturn(tx.meta.logMessages) === undefined ? BigInt(0) : jupiterOutUnits(tx.meta.logMessages);
  const withdrawn = input.fromBalances
    ? tokenUnits(tx.meta.postTokenBalances, wallet, USDC_MINT) - tokenUnits(tx.meta.preTokenBalances, wallet, USDC_MINT) - proceeds
    : sumMatches(tx.meta.logMessages, /^Program log: Withdraw request processed successfully: (\d+)$/);
  return {
    signature: tx.transaction.signatures[0],
    wallet,
    symbol: input.fill.symbol.toUpperCase(),
    closedAt: tx.blockTime,
    spotUnits: input.spotUnits,
    spotProceedsUnits: proceeds.toString(),
    withdrawnUnits: withdrawn.toString(),
    shortSize: String(Math.abs(input.fill.baseDelta)),
    shortExitUsd: input.fill.priceUsd,
    feesUsd: feesUsd(input.fill, tx.meta.fee, input.solPriceUsd),
    networkFeeLamports: tx.meta.fee,
    realisedFundingUsd: input.realisedFundingUsd,
  };
}

// ---------------------------------------------------------------------------
// Store

export async function migrateHedges(db: Client): Promise<void> {
  await db.batch(
    [
      `CREATE TABLE IF NOT EXISTS hedges (
        signature TEXT PRIMARY KEY,
        wallet TEXT NOT NULL,
        symbol TEXT NOT NULL,
        spot_mint TEXT NOT NULL,
        spot_decimals INTEGER NOT NULL,
        spot_units TEXT NOT NULL,
        spot_cost_units TEXT NOT NULL,
        margin_units TEXT NOT NULL,
        short_size TEXT NOT NULL,
        short_entry_usd REAL NOT NULL,
        fees_usd REAL NOT NULL,
        network_fee_lamports INTEGER NOT NULL,
        opened_at INTEGER NOT NULL,
        close_signature TEXT
      )`,
      "CREATE INDEX IF NOT EXISTS hedges_wallet ON hedges (wallet, close_signature)",
      `CREATE TABLE IF NOT EXISTS hedge_closes (
        signature TEXT PRIMARY KEY,
        wallet TEXT NOT NULL,
        symbol TEXT NOT NULL,
        closed_at INTEGER NOT NULL,
        spot_units TEXT NOT NULL,
        spot_proceeds_units TEXT NOT NULL,
        withdrawn_units TEXT NOT NULL,
        short_size TEXT NOT NULL,
        short_exit_usd REAL NOT NULL,
        fees_usd REAL NOT NULL,
        network_fee_lamports INTEGER NOT NULL,
        realised_funding_usd REAL
      )`,
      `CREATE TABLE IF NOT EXISTS portfolio_snapshots (
        wallet TEXT NOT NULL,
        taken_at INTEGER NOT NULL,
        equity_usd REAL NOT NULL,
        PRIMARY KEY (wallet, taken_at)
      )`,
    ],
    "write"
  );
  const existing = new Set((await db.execute("PRAGMA table_info(hedges)")).rows.map((r) => String(r.name)));
  for (const [name, type] of HEDGE_COLUMNS_ADDED) {
    if (!existing.has(name)) await db.execute(`ALTER TABLE hedges ADD COLUMN ${name} ${type}`);
  }
}

/** Columns added to `hedges` after it was created: the efficient hedge's margin token, its stake-pool rate at open, and where the spot came from. */
const HEDGE_COLUMNS_ADDED = [
  ["margin", "TEXT NOT NULL DEFAULT 'usdc'"],
  ["stake_rate", "REAL"],
  ["origin", "TEXT NOT NULL DEFAULT 'bought'"],
] as const;

export async function saveHedgeOpen(db: Client, h: HedgeOpen): Promise<void> {
  await db.execute({
    sql: `INSERT OR IGNORE INTO hedges (signature, wallet, symbol, spot_mint, spot_decimals, spot_units, spot_cost_units,
            margin_units, short_size, short_entry_usd, fees_usd, network_fee_lamports, opened_at, margin, stake_rate, origin)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      h.signature, h.wallet, h.symbol, h.spotMint, h.spotDecimals, h.spotUnits, h.spotCostUnits,
      h.marginUnits, h.shortSize, h.shortEntryUsd, h.feesUsd, h.networkFeeLamports, h.openedAt, h.margin, h.stakeRate, h.origin,
    ],
  });
}

/** Records the close and marks every hedge of that wallet and market open before it as closed by it. */
export async function saveHedgeClose(db: Client, c: HedgeClose): Promise<void> {
  await db.batch(
    [
      {
        sql: `INSERT OR IGNORE INTO hedge_closes (signature, wallet, symbol, closed_at, spot_units, spot_proceeds_units,
                withdrawn_units, short_size, short_exit_usd, fees_usd, network_fee_lamports, realised_funding_usd)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          c.signature, c.wallet, c.symbol, c.closedAt, c.spotUnits, c.spotProceedsUnits, c.withdrawnUnits,
          c.shortSize, c.shortExitUsd, c.feesUsd, c.networkFeeLamports, c.realisedFundingUsd,
        ],
      },
      {
        sql: "UPDATE hedges SET close_signature = ? WHERE wallet = ? AND symbol = ? AND close_signature IS NULL AND opened_at <= ?",
        args: [c.signature, c.wallet, c.symbol, c.closedAt],
      },
    ],
    "write"
  );
}

const toOpen = (r: Record<string, unknown>): HedgeOpen => ({
  signature: String(r.signature),
  wallet: String(r.wallet),
  symbol: String(r.symbol),
  margin: String(r.margin),
  origin: r.origin === "held" ? "held" : "bought",
  spotMint: String(r.spot_mint),
  spotDecimals: Number(r.spot_decimals),
  spotUnits: String(r.spot_units),
  spotCostUnits: String(r.spot_cost_units),
  marginUnits: String(r.margin_units),
  shortSize: String(r.short_size),
  shortEntryUsd: Number(r.short_entry_usd),
  feesUsd: Number(r.fees_usd),
  networkFeeLamports: Number(r.network_fee_lamports),
  openedAt: Number(r.opened_at),
  stakeRate: r.stake_rate === null ? null : Number(r.stake_rate),
});

/** A wallet's hedges, oldest first: still open, closed (with their close), and the closes themselves. */
const positionsSchema = z.object({
  data: z.array(
    z.object({
      marketSymbol: z.string(),
      status: z.string(),
      closedAt: z.string().nullable(),
      fundingPayment: z.string(),
    })
  ),
});

/**
 * From Phoenix's /v1/users/{wallet}/positions: the funding the `symbol`
 * position closed at `closedAt` (unix seconds, the closing transaction's
 * block time) settled over its life; null until Phoenix has indexed the close.
 */
export function findClosedPositionFunding(positionsJson: unknown, symbol: string, closedAt: number): number | null {
  const closed = positionsSchema
    .parse(positionsJson)
    .data.find(
      (p) =>
        p.status === "closed" &&
        p.closedAt !== null &&
        Date.parse(p.closedAt) / 1000 === closedAt &&
        p.marketSymbol.toUpperCase() === symbol.toUpperCase()
    );
  return closed ? Number(closed.fundingPayment) : null;
}

/** Fills in a close's realised funding once Phoenix has indexed the closed position. */
export async function setRealisedFunding(db: Client, signature: string, usd: number): Promise<void> {
  await db.execute({ sql: "UPDATE hedge_closes SET realised_funding_usd = ? WHERE signature = ?", args: [usd, signature] });
}

export async function loadHedges(
  db: Client,
  wallet: string
): Promise<{ open: HedgeOpen[]; closed: ClosedHedge[]; closes: HedgeClose[] }> {
  const [hedges, closes] = await Promise.all([
    db.execute({ sql: "SELECT * FROM hedges WHERE wallet = ? ORDER BY opened_at", args: [wallet] }),
    db.execute({ sql: "SELECT * FROM hedge_closes WHERE wallet = ? ORDER BY closed_at", args: [wallet] }),
  ]);
  const open: HedgeOpen[] = [];
  const closed: ClosedHedge[] = [];
  for (const r of hedges.rows) {
    if (r.close_signature === null) open.push(toOpen(r));
    else closed.push({ ...toOpen(r), closeSignature: String(r.close_signature) });
  }
  return {
    open,
    closed,
    closes: closes.rows.map((r) => ({
      signature: String(r.signature),
      wallet: String(r.wallet),
      symbol: String(r.symbol),
      closedAt: Number(r.closed_at),
      spotUnits: String(r.spot_units),
      spotProceedsUnits: String(r.spot_proceeds_units),
      withdrawnUnits: String(r.withdrawn_units),
      shortSize: String(r.short_size),
      shortExitUsd: Number(r.short_exit_usd),
      feesUsd: Number(r.fees_usd),
      networkFeeLamports: Number(r.network_fee_lamports),
      realisedFundingUsd: r.realised_funding_usd === null ? null : Number(r.realised_funding_usd),
    })),
  };
}

export async function walletsWithOpenHedges(db: Client): Promise<string[]> {
  const rows = await db.execute("SELECT DISTINCT wallet FROM hedges WHERE close_signature IS NULL ORDER BY wallet");
  return rows.rows.map((r) => String(r.wallet));
}

export async function saveSnapshot(db: Client, wallet: string, takenAt: number, equityUsd: number): Promise<void> {
  await db.execute({
    sql: "INSERT OR REPLACE INTO portfolio_snapshots (wallet, taken_at, equity_usd) VALUES (?, ?, ?)",
    args: [wallet, takenAt, equityUsd],
  });
}

export async function loadSnapshots(db: Client, wallet: string): Promise<{ takenAt: number; equityUsd: number }[]> {
  const rows = await db.execute({
    sql: "SELECT taken_at, equity_usd FROM portfolio_snapshots WHERE wallet = ? ORDER BY taken_at",
    args: [wallet],
  });
  return rows.rows.map((r) => ({ takenAt: Number(r.taken_at), equityUsd: Number(r.equity_usd) }));
}
