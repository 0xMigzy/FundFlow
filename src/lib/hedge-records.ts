// Hedges in Turso, recorded step by step from each landed transaction and
// Phoenix's record of its fill: the opens (table hedges), the closes
// (hedge_closes), and hourly equity snapshots for the Portfolio chart
// (portfolio_snapshots). A hedge opens in two signatures (buy on Jupiter, then
// short on Phoenix) and closes in two (buy back the short, then sell the spot).
import type { Client } from "@libsql/client";
import { z } from "zod";

import { WRAPPED_SOL_MINT } from "@/lib/hedge";
import { lamportsToSol, usdToUnits } from "@/lib/math";
import { USDC_DECIMALS, USDC_MINT } from "@/lib/wallet";

const JUPITER_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

/**
 * spotOnly: bought, no short yet (open step 2 missing). open: hedged.
 * closing: short bought back, spot not sold. closed: both legs closed.
 * soldBack: the spot was sold before any short opened.
 */
export type HedgeState = "spotOnly" | "open" | "closing" | "closed" | "soldBack";

export type HedgeOpen = {
  /** Step 1's signature: the spot buy. */
  signature: string;
  wallet: string;
  /** Phoenix market, as CoinGecko writes it (upper case). */
  symbol: string;
  state: HedgeState;
  spotMint: string;
  spotDecimals: number;
  /** Spot tokens bought, raw units. */
  spotUnits: string;
  /** USDC paid for them, raw units. */
  spotCostUnits: string;
  /** USDC the short ties up on Phoenix, raw units: its notional at entry ÷ the leverage it was opened at ("0" before the short). */
  marginUnits: string;
  /** Short size in base units ("0.16"; "0" before the short). */
  shortSize: string;
  shortEntryUsd: number;
  /** Phoenix taker fee plus both steps' network fees in dollars at the time. */
  feesUsd: number;
  networkFeeLamports: number;
  /** Unix seconds. */
  openedAt: number;
  /** Step 2's signature: the Phoenix short; null until it lands. */
  shortSignature: string | null;
};

export type HedgeClose = {
  /** Step 1's signature: the short buy-back (a sale back without a short: the sale's). */
  signature: string;
  wallet: string;
  symbol: string;
  closedAt: number;
  /** Spot tokens sold, raw units ("0" until sold). */
  spotUnits: string;
  /** USDC the spot sale returned, raw units ("0" until sold). */
  spotProceedsUnits: string;
  /** USDC withdrawn from Phoenix, raw units. */
  withdrawnUnits: string;
  shortSize: string;
  shortExitUsd: number;
  feesUsd: number;
  networkFeeLamports: number;
  /** Funding the Phoenix position settled over its life; null until Phoenix has indexed the close. */
  realisedFundingUsd: number | null;
  /** Step 2's signature: the spot sale; null until sold, or when the spot is kept. */
  spotSignature: string | null;
};

export type ClosedHedge = HedgeOpen & { closeSignature: string };

/** A landed transaction FundFlow can't record as the step it was sent for; its message is fit to show. */
export class UnrecordableError extends Error {}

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

const balancesSchema = z
  .array(z.object({ mint: z.string(), owner: z.string().optional(), uiTokenAmount: z.object({ amount: z.string() }) }))
  .optional();

// getTransaction (encoding json, v0).
const transactionSchema = z.object({
  blockTime: z.number(),
  meta: z.object({
    err: z.unknown(),
    fee: z.number(),
    logMessages: z.array(z.string()),
    preBalances: z.array(z.number()).optional(),
    postBalances: z.array(z.number()).optional(),
    preTokenBalances: balancesSchema,
    postTokenBalances: balancesSchema,
  }),
  transaction: z.object({
    signatures: z.array(z.string()).min(1),
    message: z.object({ accountKeys: z.array(z.string()).min(1) }),
  }),
});

type Landed = z.infer<typeof transactionSchema>;

function parseLanded(json: unknown): Landed {
  const tx = transactionSchema.parse(json);
  if (tx.meta.err !== null && tx.meta.err !== undefined) throw new UnrecordableError("The transaction failed on-chain; nothing changed.");
  return tx;
}

/** The fee payer: FundFlow's transactions have one signer, the wallet. */
const feePayer = (tx: Landed) => tx.transaction.message.accountKeys[0];

/** Jupiter's swap returns the output amount (u64, little endian) as return data. */
function jupiterOutUnits(logs: readonly string[]): bigint {
  const line = logs.findLast((l) => l.startsWith(`Program return: ${JUPITER_PROGRAM} `));
  if (!line) throw new UnrecordableError("The transaction has no Jupiter swap.");
  return Buffer.from(line.split(" ").at(-1)!, "base64").readBigUInt64LE(0);
}

const sumMatches = (logs: readonly string[], pattern: RegExp) =>
  logs.reduce((sum, l) => sum + BigInt(pattern.exec(l)?.[1] ?? 0), BigInt(0));

/** Phoenix's log of a USDC deposit and of a withdrawal, raw units. */
const DEPOSIT_LOG = /^Program log: Transferring (\d+) tokens to global vault$/;
const WITHDRAW_LOG = /^Program log: Withdraw request processed successfully: (\d+)$/;

const tokenUnits = (balances: z.infer<typeof balancesSchema>, owner: string, mint: string) =>
  (balances ?? []).filter((b) => b.owner === owner && b.mint === mint).reduce((s, b) => s + BigInt(b.uiTokenAmount.amount), BigInt(0));

/** How much the wallet's balance of `mint` grew in the transaction (negative when it fell). */
const tokenChange = (tx: Landed, mint: string) => tokenUnits(tx.meta.postTokenBalances, feePayer(tx), mint) - tokenUnits(tx.meta.preTokenBalances, feePayer(tx), mint);

const networkFeeUsd = (lamports: number, solPriceUsd: number) => lamportsToSol(lamports) * solPriceUsd;

/** Open step 1: USDC → the spot token on Jupiter. */
export type SpotBuy = {
  signature: string;
  wallet: string;
  boughtAt: number;
  /** Tokens received, raw units. */
  spotUnits: bigint;
  /** USDC spent, raw units. */
  costUnits: bigint;
  feesUsd: number;
  networkFeeLamports: number;
};

/**
 * The tokens a landed buy put in the wallet: its balance increase of
 * `spotMint` (wrapped SOL, which Jupiter unwraps into the wallet: Jupiter's
 * output), and the USDC it spent.
 */
export function spotBuyFromTransaction(transaction: unknown, spotMint: string, solPriceUsd: number): SpotBuy {
  const tx = parseLanded(transaction);
  const out = jupiterOutUnits(tx.meta.logMessages);
  const spotUnits = spotMint === WRAPPED_SOL_MINT ? out : tokenChange(tx, spotMint);
  const costUnits = -tokenChange(tx, USDC_MINT);
  if (spotUnits <= BigInt(0) || costUnits <= BigInt(0)) throw new UnrecordableError("The transaction isn't a USDC buy of this market's token.");
  return {
    signature: tx.transaction.signatures[0],
    wallet: feePayer(tx),
    boughtAt: tx.blockTime,
    spotUnits,
    costUnits,
    feesUsd: networkFeeUsd(tx.meta.fee, solPriceUsd),
    networkFeeLamports: tx.meta.fee,
  };
}

/** Open step 2 or close step 1: a Phoenix market order and the USDC it moved. */
export type ShortTrade = {
  signature: string;
  wallet: string;
  symbol: string;
  tradedAt: number;
  /** Base units ("0.16"). */
  size: string;
  priceUsd: number;
  /** Phoenix's fee plus the network fee in dollars. */
  feesUsd: number;
  networkFeeLamports: number;
  /** USDC deposited (open) or withdrawn (close) with the order, raw units; 0 when none. */
  usdcUnits: bigint;
};

function shortTrade(transaction: unknown, fill: PhoenixFill, solPriceUsd: number, side: "sell" | "buy"): ShortTrade {
  const tx = parseLanded(transaction);
  if (side === "sell" ? fill.baseDelta >= 0 : fill.baseDelta <= 0) {
    throw new UnrecordableError(side === "sell" ? "The transaction didn't sell on Phoenix." : "The transaction didn't buy back on Phoenix.");
  }
  return {
    signature: tx.transaction.signatures[0],
    wallet: feePayer(tx),
    symbol: fill.symbol.toUpperCase(),
    tradedAt: tx.blockTime,
    size: String(Math.abs(fill.baseDelta)),
    priceUsd: fill.priceUsd,
    feesUsd: fill.feesUsd + networkFeeUsd(tx.meta.fee, solPriceUsd),
    networkFeeLamports: tx.meta.fee,
    usdcUnits: sumMatches(tx.meta.logMessages, side === "sell" ? DEPOSIT_LOG : WITHDRAW_LOG),
  };
}

/** Open step 2: Phoenix's sell fill and the USDC margin deposited with it (Phoenix's deposit log; 0 without a deposit). */
export const shortOpenFromTransaction = (input: { transaction: unknown; fill: PhoenixFill; solPriceUsd: number }) =>
  shortTrade(input.transaction, input.fill, input.solPriceUsd, "sell");

/** Close step 1: Phoenix's buy-back fill and the USDC withdrawn with it (Phoenix's withdrawal log). */
export const shortCloseFromTransaction = (input: { transaction: unknown; fill: PhoenixFill; solPriceUsd: number }) =>
  shortTrade(input.transaction, input.fill, input.solPriceUsd, "buy");

/** Close step 2 (or a sale back without a short): the spot token → USDC on Jupiter. */
export type SpotSale = {
  signature: string;
  wallet: string;
  soldAt: number;
  /** Tokens sold, raw units. */
  spotUnits: bigint;
  /** USDC received: Jupiter's output, raw units. */
  proceedsUnits: bigint;
  feesUsd: number;
  networkFeeLamports: number;
};

/**
 * What a landed sale of `spotMint` returned (Jupiter's output, which must
 * have reached the wallet as USDC) and the tokens it took: the wallet's
 * balance decrease (native SOL: the lamports it lost beyond the network fee,
 * plus any wrapped SOL it held).
 */
export function spotSaleFromTransaction(transaction: unknown, spotMint: string, solPriceUsd: number): SpotSale {
  const tx = parseLanded(transaction);
  const proceedsUnits = jupiterOutUnits(tx.meta.logMessages);
  const lamportsSold = () => {
    const [pre, post] = [tx.meta.preBalances?.[0], tx.meta.postBalances?.[0]];
    return pre === undefined || post === undefined ? BigInt(0) : BigInt(pre - post - tx.meta.fee);
  };
  const spotUnits = -tokenChange(tx, spotMint) + (spotMint === WRAPPED_SOL_MINT ? lamportsSold() : BigInt(0));
  if (proceedsUnits <= BigInt(0) || spotUnits <= BigInt(0) || tokenChange(tx, USDC_MINT) <= BigInt(0)) {
    throw new UnrecordableError("The transaction isn't a sale of this market's token for USDC.");
  }
  return {
    signature: tx.transaction.signatures[0],
    wallet: feePayer(tx),
    soldAt: tx.blockTime,
    spotUnits,
    proceedsUnits,
    feesUsd: networkFeeUsd(tx.meta.fee, solPriceUsd),
    networkFeeLamports: tx.meta.fee,
  };
}

/** Withdrawal step: the USDC Phoenix's log says it sent to the wallet, raw units; refuses a transaction without one. */
export function withdrawalFromTransaction(transaction: unknown): { signature: string; wallet: string; withdrawnUnits: bigint } {
  const tx = parseLanded(transaction);
  const withdrawnUnits = sumMatches(tx.meta.logMessages, WITHDRAW_LOG);
  if (withdrawnUnits <= BigInt(0)) throw new UnrecordableError("The transaction has no Phoenix withdrawal.");
  return { signature: tx.transaction.signatures[0], wallet: feePayer(tx), withdrawnUnits };
}

/**
 * The USDC a short ties up on Phoenix, raw units: its notional at entry ÷
 * the leverage it was opened at; without a leverage, the USDC deposited with it.
 */
export function reservedMarginUnits(trade: Pick<ShortTrade, "size" | "priceUsd" | "usdcUnits">, leverage: number | null): bigint {
  return leverage === null ? trade.usdcUnits : usdToUnits((Number(trade.size) * trade.priceUsd) / leverage, USDC_DECIMALS);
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
  for (const [table, columns] of COLUMNS_ADDED) {
    const existing = new Set((await db.execute(`PRAGMA table_info(${table})`)).rows.map((r) => String(r.name)));
    for (const [name, type, backfill] of columns) {
      if (existing.has(name)) continue;
      await db.execute(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      if (backfill) await db.execute(backfill);
    }
  }
}

/**
 * Columns added after the tables were created, with what rows from before
 * them hold. Rows recorded before two-step hedges were one transaction each:
 * a hedge's short landed with its buy, a close's sale with its buy-back. Their
 * `state` stays NULL and reads from close_signature (stateOf).
 * Columns since retired (margin, stake_rate, origin) stay in old tables, unused.
 */
const COLUMNS_ADDED: readonly (readonly [string, readonly (readonly [string, string, string | null])[]])[] = [
  [
    "hedges",
    [
      ["state", "TEXT", null],
      ["short_signature", "TEXT", "UPDATE hedges SET short_signature = signature"],
    ],
  ],
  ["hedge_closes", [["spot_signature", "TEXT", "UPDATE hedge_closes SET spot_signature = signature"]]],
];

/** A row's state; NULL (recorded before states) reads as closed once it has a close, else open. */
const STATE = "COALESCE(state, CASE WHEN close_signature IS NULL THEN 'open' ELSE 'closed' END)";

const stateOf = (r: Record<string, unknown>): HedgeState =>
  r.state === null || r.state === undefined ? (r.close_signature === null ? "open" : "closed") : (String(r.state) as HedgeState);

export async function saveHedgeOpen(db: Client, h: HedgeOpen): Promise<void> {
  await db.execute({
    sql: `INSERT OR IGNORE INTO hedges (signature, wallet, symbol, spot_mint, spot_decimals, spot_units, spot_cost_units,
            margin_units, short_size, short_entry_usd, fees_usd, network_fee_lamports, opened_at, state, short_signature)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      h.signature, h.wallet, h.symbol, h.spotMint, h.spotDecimals, h.spotUnits, h.spotCostUnits,
      h.marginUnits, h.shortSize, h.shortEntryUsd, h.feesUsd, h.networkFeeLamports, h.openedAt, h.state, h.shortSignature,
    ],
  });
}

/** Open step 1: the bought spot, waiting for its short. */
export function spotOnlyHedge(buy: SpotBuy, spot: { symbol: string; spotMint: string; spotDecimals: number }): HedgeOpen {
  return {
    signature: buy.signature,
    wallet: buy.wallet,
    symbol: spot.symbol.toUpperCase(),
    state: "spotOnly",
    spotMint: spot.spotMint,
    spotDecimals: spot.spotDecimals,
    spotUnits: buy.spotUnits.toString(),
    spotCostUnits: buy.costUnits.toString(),
    marginUnits: "0",
    shortSize: "0",
    shortEntryUsd: 0,
    feesUsd: buy.feesUsd,
    networkFeeLamports: buy.networkFeeLamports,
    openedAt: buy.boughtAt,
    shortSignature: null,
  };
}

/** The state of the hedge whose spot buy is `signature`; null when none is recorded. */
export async function hedgeState(db: Client, signature: string): Promise<HedgeState | null> {
  const { rows } = await db.execute({ sql: "SELECT state, close_signature FROM hedges WHERE signature = ?", args: [signature] });
  return rows.length ? stateOf(rows[0]) : null;
}

/**
 * Open step 2: the wallet's oldest bought-only hedge on the market becomes
 * open with the short, its margin and the fees. Saved again, the same short
 * changes nothing. Null when no bought-only hedge waits for it.
 */
export async function saveShortOpen(db: Client, short: ShortTrade, marginUnits: bigint): Promise<HedgeState | null> {
  const done = await db.execute({ sql: `SELECT ${STATE} AS s FROM hedges WHERE short_signature = ?`, args: [short.signature] });
  if (done.rows.length) return String(done.rows[0].s) as HedgeState;
  const updated = await db.execute({
    sql: `UPDATE hedges SET state = 'open', short_size = ?, short_entry_usd = ?, margin_units = ?,
            fees_usd = fees_usd + ?, network_fee_lamports = network_fee_lamports + ?, short_signature = ?
          WHERE signature = (
            SELECT signature FROM hedges WHERE wallet = ? AND symbol = ? AND state = 'spotOnly' ORDER BY opened_at, signature LIMIT 1
          ) AND state = 'spotOnly'`,
    args: [short.size, short.priceUsd, marginUnits.toString(), short.feesUsd, short.networkFeeLamports, short.signature, short.wallet, short.symbol],
  });
  return updated.rowsAffected ? "open" : null;
}

/**
 * Close step 1: the close (its spot pending) and every open hedge of that
 * wallet and market opened before it, now closing. Saved again, the same
 * buy-back changes nothing. Null when the wallet has no open hedge there.
 */
export async function saveShortClose(db: Client, short: ShortTrade, realisedFundingUsd: number | null): Promise<HedgeState | null> {
  const done = await db.execute({ sql: "SELECT 1 FROM hedge_closes WHERE signature = ?", args: [short.signature] });
  if (done.rows.length) return "closing";
  const open = `wallet = ? AND symbol = ? AND ${STATE} = 'open' AND opened_at <= ?`;
  const market = [short.wallet, short.symbol, short.tradedAt];
  // One write transaction: the close only goes in with the hedges it closes.
  const [, moved] = await db.batch(
    [
      {
        sql: `INSERT INTO hedge_closes (signature, wallet, symbol, closed_at, spot_units, spot_proceeds_units, withdrawn_units,
                short_size, short_exit_usd, fees_usd, network_fee_lamports, realised_funding_usd, spot_signature)
              SELECT ?, ?, ?, ?, '0', '0', ?, ?, ?, ?, ?, ?, NULL WHERE EXISTS (SELECT 1 FROM hedges WHERE ${open})`,
        args: [
          short.signature, short.wallet, short.symbol, short.tradedAt, short.usdcUnits.toString(),
          short.size, short.priceUsd, short.feesUsd, short.networkFeeLamports, realisedFundingUsd, ...market,
        ],
      },
      { sql: `UPDATE hedges SET state = 'closing', close_signature = ? WHERE ${open}`, args: [short.signature, ...market] },
    ],
    "write"
  );
  return moved.rowsAffected ? "closing" : null;
}

/**
 * Close step 2, or a sale back before any short: with closing hedges on the
 * market, the sale completes their newest close and they're closed; else the
 * bought-only hedges are sold back, with a close of their own (no short, so
 * no withdrawal and no funding). Saved again, the same sale changes nothing.
 * Null when neither is waiting.
 */
export async function saveSpotSale(db: Client, sale: SpotSale, symbol: string): Promise<"closed" | "soldBack" | null> {
  const done = await db.execute({ sql: "SELECT signature FROM hedge_closes WHERE spot_signature = ?", args: [sale.signature] });
  if (done.rows.length) return String(done.rows[0].signature) === sale.signature ? "soldBack" : "closed";
  const market = [sale.wallet, symbol.toUpperCase()];
  const pending = await db.execute({
    sql: `SELECT c.signature FROM hedge_closes c
          WHERE c.wallet = ? AND c.symbol = ? AND c.spot_signature IS NULL
            AND EXISTS (SELECT 1 FROM hedges h WHERE h.close_signature = c.signature AND h.state = 'closing')
          ORDER BY c.closed_at DESC LIMIT 1`,
    args: market,
  });
  const units = [sale.spotUnits.toString(), sale.proceedsUnits.toString()];
  if (pending.rows.length) {
    const [filled] = await db.batch(
      [
        {
          sql: `UPDATE hedge_closes SET spot_units = ?, spot_proceeds_units = ?, spot_signature = ?,
                  fees_usd = fees_usd + ?, network_fee_lamports = network_fee_lamports + ?
                WHERE signature = ? AND spot_signature IS NULL`,
          args: [...units, sale.signature, sale.feesUsd, sale.networkFeeLamports, String(pending.rows[0].signature)],
        },
        {
          sql: `UPDATE hedges SET state = 'closed' WHERE wallet = ? AND symbol = ? AND state = 'closing'
                  AND EXISTS (SELECT 1 FROM hedge_closes WHERE spot_signature = ?)`,
          args: [...market, sale.signature],
        },
      ],
      "write"
    );
    return filled.rowsAffected ? "closed" : null;
  }
  const spotOnly = "wallet = ? AND symbol = ? AND state = 'spotOnly'";
  const [, soldBack] = await db.batch(
    [
      {
        sql: `INSERT INTO hedge_closes (signature, wallet, symbol, closed_at, spot_units, spot_proceeds_units, withdrawn_units,
                short_size, short_exit_usd, fees_usd, network_fee_lamports, realised_funding_usd, spot_signature)
              SELECT ?, ?, ?, ?, ?, ?, '0', '0', 0, ?, ?, 0, ? WHERE EXISTS (SELECT 1 FROM hedges WHERE ${spotOnly})`,
        args: [sale.signature, ...market, sale.soldAt, ...units, sale.feesUsd, sale.networkFeeLamports, sale.signature, ...market],
      },
      { sql: `UPDATE hedges SET state = 'soldBack', close_signature = ? WHERE ${spotOnly}`, args: [sale.signature, ...market] },
    ],
    "write"
  );
  return soldBack.rowsAffected ? "soldBack" : null;
}

const toOpen = (r: Record<string, unknown>): HedgeOpen => ({
  signature: String(r.signature),
  wallet: String(r.wallet),
  symbol: String(r.symbol),
  state: stateOf(r),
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
  shortSignature: r.short_signature === null ? null : String(r.short_signature),
});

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

/** A wallet's hedges by state, oldest first, and its closes. */
export async function loadHedges(
  db: Client,
  wallet: string
): Promise<{ open: HedgeOpen[]; spotOnly: HedgeOpen[]; closing: HedgeOpen[]; closed: ClosedHedge[]; closes: HedgeClose[] }> {
  const [hedges, closes] = await Promise.all([
    db.execute({ sql: "SELECT * FROM hedges WHERE wallet = ? ORDER BY opened_at, signature", args: [wallet] }),
    db.execute({ sql: "SELECT * FROM hedge_closes WHERE wallet = ? ORDER BY closed_at, signature", args: [wallet] }),
  ]);
  const loaded = { open: [] as HedgeOpen[], spotOnly: [] as HedgeOpen[], closing: [] as HedgeOpen[], closed: [] as ClosedHedge[] };
  for (const r of hedges.rows) {
    const h = toOpen(r);
    if (h.state === "closed" || h.state === "soldBack") loaded.closed.push({ ...h, closeSignature: String(r.close_signature) });
    else loaded[h.state].push(h);
  }
  return {
    ...loaded,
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
      spotSignature: r.spot_signature === null ? null : String(r.spot_signature),
    })),
  };
}

/** Wallets holding anything FundFlow opened: an open hedge, or spot bought or still held without a short. */
export async function walletsWithOpenHedges(db: Client): Promise<string[]> {
  const rows = await db.execute(`SELECT DISTINCT wallet FROM hedges WHERE ${STATE} IN ('open', 'spotOnly', 'closing') ORDER BY wallet`);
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
