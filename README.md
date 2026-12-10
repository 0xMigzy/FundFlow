# FundFlow

Find Solana funding-rate hedges, then open and close them in one wallet signature.

**Live:** [fundflow-sol.vercel.app](https://fundflow-sol.vercel.app) · Built for the CoinGecko Long Tail hackathon on Superteam Earn.

## What it does

Perpetual futures pay funding every hour. When a perp trades above spot, shorts get paid. A hedge holds a short and an equal long, so price moves cancel out and the funding is what's left. FundFlow finds these hedges, checks them against CoinGecko data, and opens and closes them in one transaction.

- **Spot + perp (Phoenix + Jupiter).** Buy a coin's Solana token on Jupiter and short the same dollar amount on Phoenix. Markets are ranked by net APR after fees over a 7-day hold, with return on capital and a risk grade. Two hedge types:
  - **Standard hedge** (any coin): one transaction swaps USDC for the token on Jupiter, deposits USDC margin on Phoenix and opens the short. It ties up about twice the hedge size.
  - **Efficient hedge** (behind `NEXT_PUBLIC_EFFICIENT_HEDGE`, JitoSOL first): the JitoSOL you buy goes straight to Phoenix as margin for a SOL short, plus a USDC top-up for Phoenix's haircut. It ties up the spot plus the top-up (1.2× at JitoSOL's 20% haircut) and earns staking. Haircut, caps, oracle and active status are read live from Phoenix's collateral registry; the short is the JitoSOL × its stake pool's exchange rate. It is off in production until a real mainnet test passes.
  - Both land whole or not at all, and both are simulated before your wallet opens. **Portfolio** shows each open hedge (funding earned, staking earned for efficient hedges, fees, net PnL, net delta, margin health) and closes it in one transaction. History lists opens, closes and funding payments with Solscan links.
- **CoinGecko checks on every Spot + perp hedge**, in the preview and the grade, each tagged "via CoinGecko":
  - **Will it last:** Phoenix funding against the market median of the ranked non-Solana venues for the same coin (each venue's interval normalised, at least 3 venues). Within ±50%: "Market-wide · likely to last"; above 2×: "Phoenix only · may fade fast".
  - **Exit liquidity:** reserves of the spot token's top Solana pools (`/onchain/networks/solana/tokens/{mint}/pools`). Thin under $250k, or when the hedge is over 1% of it.
  - **Entry basis:** Phoenix's mark against CoinGecko's spot price, as "Entry basis ±X% ≈ N days of funding"; flagged when the short starts below spot by more than 2 days of funding.
  - **Stock peg** (stocks and ETFs): the xStocks token against CoinGecko's price of the stock (its RWA price, every tokenised version together); flagged over 1%.
  - **Efficient hedges add** the margin token's peg to its underlying (JitoSOL against SOL × the stake pool's rate; flagged over 0.5%), its 30-day staking yield (from its price ratio to SOL) and its exit liquidity.

  Grades explain themselves in plain words ("B: funding paid 6 of 7 days, exit liquidity $2.1M, peg gap 0.3%"). A failed check warns you before you sign; it never blocks.
- **Perp + perp scanner (34 venues, one leg always on Solana).** The four Solana venues (Phoenix, Pacifica, BULK, Backpack) are paired with each other and with 15 CEXs and 15 perp DEXs. Two markets pair only when CoinGecko gives them the same coin id (or RWA id for stocks); a ticker match alone is never enough. For each coin, the screen shows the best pair with its spread, net APR and return on capital after both venues' taker fees, the price difference and a risk grade; pairs over 100% spread APR show "Check before trading". A venue picker (Solana, CEX, Perp DEX) chooses which venues to pair. You place these trades on the venues.
- **Discover.** The top Spot + perp, Perp + perp and TradFi picks, where funding is highest by type of coin, and the day's biggest moves.
- **Data & methodology** (`/methodology`). Every source, formula and threshold, with worked examples.

## Proof: a real hedge on mainnet

Opened and closed from the live site with one wallet signature each:

| | Transaction | What happened |
|---|---|---|
| Open, 9 Dec 2026 14:17 UTC | [2mcGkoXr…cayz3525U](https://solscan.io/tx/2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U) | Bought 0.1615 SOL on Jupiter for 10 USDC, deposited 10 USDC on Phoenix and shorted 0.16 SOL at $61.95 |
| Close, 9 Dec 2026 15:05 UTC | [2kFuvtva…Uadqrxzga1R](https://solscan.io/tx/2kFuvtvaZxYpyQZ5bYRnLpcgtbTepKwcFiUaWXaFPw4Cb86QfE9Tp6KvCXd8BxFHc35M1AiSSdJeNUadqrxzga1R) | Sold the SOL for 10.15 USDC, bought the short back at $62.90 (reduce-only) and withdrew 9.75 USDC from Phoenix; the position had earned $0.000112 of funding |

Each transaction has the wallet as its only signer. If any instruction fails, none of them take effect. These are standard hedges; the efficient hedge waits for its own $10 mainnet test before it is switched on.

## CoinGecko endpoints and where they show

All market data is fetched on the server with the CoinGecko Pro API (`src/lib/coingecko.ts`) and cached. Every screen that shows it has the footer "Data by CoinGecko API · Built on Solana".

| Endpoint | Used for | Screens |
|---|---|---|
| `/derivatives` | Funding rate of every perp on the 30 non-Solana venues (refreshed every 10 minutes), and price, open interest, 24h volume and bid-ask spread of every perp on all 34 | Discover, Spot + perp, Perp + perp, Portfolio (next funding payment), header (venue count, data age) |
| `/derivatives` (stored hourly by the cron) | 24-hour funding changes and the "Funding flipped" flag; the other venues' hourly rates that Perp + perp grades come from | Discover, Spot + perp, Perp + perp |
| `/derivatives/exchanges` | Venue logos (every page) | Discover, Spot + perp, Perp + perp, venue picker, Data & methodology |
| `/coins/markets` | Coin names, logos and categories (Meme, DeFi, AI…) | Discover, Spot + perp, Perp + perp, footer (Solana logo) |
| `/rwas/markets` | Names and logos of tokenised stocks and ETFs | Spot + perp, Perp + perp |
| `/coins/list?include_platform=true` | Each coin's Solana mint, which is the token Spot + perp buys on Jupiter | Spot + perp, Portfolio (which token a recorded hedge holds) |
| `/simple/price` | SOL and USDC prices, to value the connected wallet; spot token prices for the entry-basis and peg checks | Header wallet button, Spot + perp checks |
| `/onchain/networks/solana/tokens/{mint}/pools` | Reserves of each spot token's (and margin token's) top Solana pools: exit liquidity | Spot + perp checks |
| `/rwas/markets` (price) | Each stock's RWA price, for the xStocks peg check | Spot + perp checks |
| `/coins/{id}/market_chart` | 30 days of daily prices: an LST's staking yield from its price ratio to SOL | Efficient hedge preview |

Other sources:
- **Phoenix:** funding intervals and fees, the short side of a hedge, and the wallet's position, fills and funding history.
- **Jupiter:** spot round-trip costs, swap instructions and token prices.
- **The four Solana venues (Phoenix, Pacifica, BULK, Backpack):** their own APIs give the 7-day hourly history behind risk grades and the current funding, refreshed every 2 minutes; CoinGecko has no funding history.
- **CoinGecko (Analyst API, full precision for most venues):** the other 30 venues' funding, plus every venue's markets, open interest, volume, logos and prices, on-chain liquidity and peg data. The check inputs are cached 10 minutes.
- **Phoenix collateral registry** (`/v1/collateral/assets`) and the **Jito stake pool** account: margin haircut, caps, oracle, active status and JitoSOL's exchange rate, read live for efficient hedges.
- **Low precision:** Lighter, Lighter (Robinhood Chain) and Extended round their own hourly funding rates to 0.0001% (±0.44% APR), so their pairs are tagged "Low precision (venue rounding)" and never ranked at the top.
- **18 venues that set funding intervals per market:** read hourly from each venue's public API. The checked interval, fee and source for every venue are in `src/lib/venues.ts` and on `/methodology`.

The full table is on `/methodology`.

## How the numbers are calculated

Every number on screen comes from one file, [`src/lib/math.ts`](src/lib/math.ts), and each function there has unit tests in [`src/lib/math.test.ts`](src/lib/math.test.ts). The main formulas:

| Number | Formula |
|---|---|
| Hourly rate | venue rate per funding interval ÷ hours in that market's interval (1, 4 or 8h; read per market where a venue varies it) |
| Funding APR | hourly rate × 24 × 365 |
| You earn per day | amount × hourly rate × 24 |
| Fees (Spot + perp) | Phoenix taker fee × 2 + Phoenix bid-ask spread + what a $1,000 Jupiter buy-and-sell round trip loses |
| Break-even | fees ÷ earnings per day |
| Net APR | (7 days of earnings − fees) ÷ amount × 365 ÷ 7 |
| Return on capital | (7 days of funding + staking − fees) ÷ capital × 365 ÷ 7; capital is spot + USDC margin (standard), spot + haircut top-up (efficient), or the size on each leg (Perp + perp) |
| Market median | median funding APR of the ranked non-Solana venues for the coin, one market per venue (its deepest) |
| Entry basis in days | \|mark − spot\| ÷ spot ÷ (hourly rate × 24) |
| Peg gap | token price ÷ (underlying price × exchange rate) − 1 |
| Efficient hedge | top-up = spot × haircut; short = LST amount × stake-pool rate, to the nearest lot; staking yield = (LST/SOL now ÷ 30 days ago − 1) × 365 ÷ 30 |
| Spread (Perp + perp) | short venue APR − long venue APR |
| Net APR (Perp + perp) | (7 days of spread − both legs' taker fees to open and close) ÷ size × 365 ÷ 7 |
| Net PnL (Portfolio) | spot value − spot cost + short PnL + funding − fees |
| Net delta (Portfolio) | spot tokens − short size, and its dollar value at Jupiter's spot price |

A one-click hedge also uses `math.ts` to size itself:
- **Short size:** the amount at Phoenix's mark price, rounded down to whole lots. The preview shows what that rounding leaves unhedged.
- **Price limits:** 1% from the mark on the short, 1% slippage on the swap.
- **Compute and network fee:** the transaction's compute limit is what the simulation used × 1.5, and the network fee is worked out from that limit.

The whole test suite (`npm run test`, 34 files) also covers the CoinGecko checks, the efficient hedge, grading, the transaction builder, the hedge flow, recording and Portfolio, against recorded API and RPC responses in [`src/lib/__fixtures__`](src/lib/__fixtures__).

## Risk grades

Each hedge gets four checks ([`src/lib/grades.ts`](src/lib/grades.ts), tested in `grades.test.ts`), and Spot + perp hedges get the four CoinGecko checks above ([`src/lib/hedge-checks.ts`](src/lib/hedge-checks.ts)):

1. **Steady funding:** over the last 7 days, shorts were paid in at least 90% of hours, and the APR's standard deviation was under 20 percentage points.
2. **Liquidity:** at least $100K open interest and $100K of 24h volume, and a bid-ask spread under 0.10% where CoinGecko reports one.
3. **Quick break-even:** fees are earned back within 5 days.
4. **No warning flags:** not a tokenised stock or ETF while the US market is closed.

**A** passes every check, **B** fails one, **C** fails two or more. A market without 7 days of history shows "Building history" instead of a grade.

## Architecture

```mermaid
flowchart LR
  B[Browser + wallet] -->|pages, /api/*| V[Next.js on Vercel]
  V --> CG[CoinGecko API]
  V --> PX[Phoenix API]
  V --> J[Jupiter API]
  V --> P2[Other venue APIs]
  V -->|/api/rpc proxy| RPC[Solana RPC]
  V <--> T[(Turso)]
  GH[GitHub Actions, hourly] -->|/api/cron/snapshot| V
```

- **Vercel (Next.js App Router, serverless).** Pages render on the server. API routes:
  - `/api/hedge` and `/api/hedge/close` build and check transactions.
  - `/api/hedge/simulate` is the last check before signing.
  - `/api/hedges` records a confirmed open or close.
  - `/api/portfolio` serves the Portfolio page.
  - `/api/rpc` forwards a fixed list of Solana RPC methods, so the RPC URL never reaches the browser.

  Nothing runs in the background and nothing is written to disk.
- **Turso (libSQL).** Holds:
  - funding snapshots and 7-day funding history
  - per-market funding intervals (and MEXC and Phoenix per-market fees) for 18 venues
  - each recorded hedge's margin (USDC or the margin token) and, for efficient hedges, the stake-pool rate at open
  - the last 168 hourly rates of every other venue's market that can pair with a Solana venue
  - Jupiter spot quotes
  - recorded hedges, closes and hourly portfolio equity
  - per-IP rate limits
- **GitHub Actions, hourly** ([`.github/workflows/snapshot.yml`](.github/workflows/snapshot.yml)). Calls `/api/cron/snapshot` at one minute past every hour, authenticated with `CRON_SECRET`. Each run does six things:
  - stores every Solana perp's funding rate, from the venues' own APIs
  - reads every per-market funding interval (18 venues)
  - tops up 7 days of hourly funding from the four Solana venues
  - records this hour's rate of every other venue's market that can pair with them (table `funding_weeks`, written in batches)
  - records the equity of wallets with open hedges
  - quotes a batch of Phoenix markets' spot tokens on Jupiter

  The route creates its tables on first run and keeps eight days of funding data. It runs in `fra1` (`vercel.json`) because Binance and Bybit refuse US requests.
- **CI** runs lint, typecheck, tests and build on every push, and gitleaks scans each commit for secrets.

## Run locally

Requires Node 20.9 or later.

```sh
npm install
cp .env.example .env.local   # then fill in the values
npm run dev
```

Environment variables (names from `.env.example`):

| Name | What it is |
|---|---|
| `COINGECKO_API_KEY` | CoinGecko Pro API key (server only) |
| `COINGECKO_BASE_URL` | Optional; defaults to the Pro API |
| `JUPITER_API_KEY` | Optional; without it Jupiter requests are rate-limited |
| `SOLANA_RPC_URL` | Mainnet RPC used by the server and by `/api/rpc` |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Turso database |
| `CRON_SECRET` | Bearer token for `/api/cron/snapshot` |
| `NEXT_PUBLIC_PHOENIX_LUT` | Address of FundFlow's Phoenix lookup table; the Hedge button only appears once it is set |
| `NEXT_PUBLIC_EFFICIENT_HEDGE` | `1` shows and builds efficient hedges (JitoSOL margin); leave unset in production until the mainnet test passes |
| `PHOENIX_API_URL`, `PHOENIX_ENABLED` | Listed in `.env.example`, not read by the code yet |

To fill a local database, call the cron route a few times. Risk grades need 7 days of history, so a fresh database shows "Building history" at first.

```sh
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/snapshot
```

One-click hedges need a lookup table of Phoenix's accounts, because without it the transaction is too large. To create one:
1. Open `/dev/lut`; it only exists in development.
2. Connect the wallet that should own the table and sign the transactions there.
3. Set the address it shows as `NEXT_PUBLIC_PHOENIX_LUT`.

When Phoenix lists new markets, repeat this to add their accounts.

Checks, the same four CI runs: `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`.

## Safety

- **Non-custodial.** FundFlow never holds keys or funds. Your wallet signs; the server only builds unsigned transactions and reads public data. API keys and the RPC URL stay on the server.
- **One signer, explicit limits.** The wallet is the only signer. Every transaction sets its compute-unit limit, priority fee and loaded-account-data limit.
- **Checked before you sign.** Before the preview, the server checks:
  - your USDC and SOL
  - that Phoenix has activated the wallet
  - that the transaction fits Solana's limits (1,232 bytes, 64 accounts)
  - that it succeeds in a simulation

  Right before the wallet opens, the exact transaction is simulated again with `sigVerify: false` and its own blockhash. If that fails, the reason is shown and the wallet is never asked.
- **All or nothing.** Opening and closing are each one transaction:
  - The short must fill completely within 1% of the mark.
  - The swap must stay within 1% of its quote.
  - The close's buy-back is reduce-only, so it can only shrink the position.

  If any part fails, the whole transaction fails and nothing changes except the network fee.
- **Sign, then send.** The wallet is only asked to `signTransaction`. FundFlow sends the signed transaction through its own RPC with preflight checks on, then waits for confirmation before reporting success.
- **Records come from the chain.** Portfolio and History are built from the confirmed transaction and Phoenix's record of the fill, not from anything the browser reports.
