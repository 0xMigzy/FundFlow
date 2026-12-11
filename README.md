FundFlow lets you earn funding on Solana without betting on price: a price-neutral hedge, opened with two quick signatures (buy on Jupiter, then short on Phoenix), with CoinGecko data checking both before you sign.

# FundFlow

**Live:** [fundflow-sol.vercel.app](https://fundflow-sol.vercel.app) · Built for the CoinGecko Long Tail hackathon on Superteam Earn.

**Mainnet proof** (opened and closed from the live site, one wallet signature each):
- Open: [2mcGkoXr…cayz3525U on Solscan](https://solscan.io/tx/2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U) — bought 0.1615 SOL on Jupiter for 10 USDC, deposited 10 USDC on Phoenix and shorted 0.16 SOL at $61.95 (9 Dec 2026 14:17 UTC).
- Close: [2kFuvtva…Uadqrxzga1R on Solscan](https://solscan.io/tx/2kFuvtvaZxYpyQZ5bYRnLpcgtbTepKwcFiUaWXaFPw4Cb86QfE9Tp6KvCXd8BxFHc35M1AiSSdJeNUadqrxzga1R) — sold the SOL for 10.15 USDC, bought the short back at $62.90 (reduce-only) and withdrew 9.75 USDC from Phoenix (9 Dec 2026 15:05 UTC).

## Setup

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
| `NEXT_PUBLIC_PHOENIX_LUT` | Address of FundFlow's Phoenix lookup table; the Earn button only appears once it is set |

To fill a local database, call the cron route a few times. Risk grades need 7 days of history, so a fresh database shows "Building history" at first.

```sh
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/snapshot
```

Earn builds its Phoenix steps with a lookup table of Phoenix's accounts, which keeps them within Solana's size limits. To create one:
1. Open `/dev/lut`; it only exists in development.
2. Connect the wallet that should own the table and sign the transactions there.
3. Set the address it shows as `NEXT_PUBLIC_PHOENIX_LUT`.

When Phoenix lists new markets, repeat this to add their accounts.

Checks, the same four CI runs: `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`.

## How CoinGecko API is used

All market data is fetched on the server (`src/lib/coingecko.ts`) and cached; the key never reaches the browser. Every data screen keeps the footer "Data by CoinGecko API · Built on Solana", linked to the CoinGecko API with its logo, as CoinGecko's [attribution guide](https://brand.coingecko.com/resources/attribution-guide) asks.

| Endpoint | What it powers | Screen |
|---|---|---|
| `/derivatives` | Funding rate of every perp on the non-Solana venues, and price, open interest, 24h volume and bid-ask spread of every perp; stored hourly by the cron for "Funding flipped" and the other venues' hourly rates on assets a Solana venue lists | Overview, Earn, Scan, Portfolio (next funding payment) |
| `/derivatives/exchanges` | Venue logos | Overview, Earn, Data & methodology |
| `/coins/markets` | Coin names and logos; the largest coins per category (Meme, DeFi, AI…) | Overview, Earn, Scan, footer (Solana logo) |
| `/coins/list?include_platform=true` | Each coin's Solana mint, the token a hedge buys on Jupiter | Earn, Portfolio |
| `/simple/price` | SOL and USDC prices to value the connected wallet; spot prices for the entry-basis check | Header wallet button, Earn, Earn dialog |
| `/rwas/markets` | Names, logos and prices of tokenised stocks and ETFs, for the stock peg check | Earn, Scan |
| `/onchain/networks/solana/tokens/{mint}/pools` | Reserves of each spot token's top Solana pools: exit liquidity | Earn, Earn dialog |

Other sources: Phoenix (funding intervals, fees, the short, the wallet's position, fills and funding history), Jupiter (spot round-trip costs, swaps, token prices), the Solana venues' own APIs (7-day hourly funding history; CoinGecko has no funding history), and 18 venues' public APIs for per-market funding intervals. Checked intervals, fees and sources per venue are in `src/lib/venues.ts` and on `/methodology`.

## How Solana is used

- **Two signatures, one protocol each:** opening is a Jupiter swap from USDC to the coin (a direct route when there is one), then, once it has landed and FundFlow has read how much was received, a Phoenix transaction that deposits USDC margin (none if the Phoenix balance already covers it) and shorts that amount. Closing goes short first: buy the short back reduce-only and withdraw its margin, then sell the coin on Jupiter. Each step is a versioned (v0) transaction; the Phoenix steps use FundFlow's address lookup table of Phoenix accounts (`NEXT_PUBLIC_PHOENIX_LUT`).
- **Simulate before sign:** each transaction is simulated before the preview and again right before the wallet opens; if the simulation fails, the reason is shown and the wallet is never asked. The wallet is the only signer.
- **Full fill or revert, per step:** the short must fill completely within 1% of the mark and the swap stay within 1% of its quote. If a step fails, that transaction reverts and changes nothing except its network fee.
- **Between the two signatures:** if the short fails or is declined after the buy, you hold the coin without a short; FundFlow says so and offers Retry short or Sell back to USDC (on Portfolio too). If the sale fails after a close, it offers Retry sell or Keep it.

Two mainnet transactions made with the earlier one-transaction version are listed under Real transactions on `/methodology`.

## Screenshots

| Overview | Earn |
|---|---|
| ![Overview](docs/screenshots/overview.png) | ![Earn](docs/screenshots/earn.png) |

| Earn dialog | Scan |
|---|---|
| ![Earn dialog](docs/screenshots/earn-dialog.png) | ![Scan](docs/screenshots/scan.png) |

| Portfolio |
|---|
| ![Portfolio](docs/screenshots/portfolio.png) |

## What it does

Perpetual futures pay funding every hour. When a perp trades above spot, shorts get paid. A hedge holds a short and an equal long, so price moves cancel out; what's left is the funding. Price-neutral isn't risk-free: funding can flip, and venues or tokens can fail.

- **Overview** (`/`). The best hedge right now, worked through step by step with its own figures, and every market Earn lists.
- **Earn** (`/earn`). Every Phoenix market whose funding pays shorts and whose spot token Jupiter can trade, in one table: Earns/yr (return on capital after fees over a 7-day example hold, negative when fees take longer to pay back), per $1,000 a day, payback, the CoinGecko checks and a risk grade. Earn buys the token on Jupiter, then shorts it on Phoenix with USDC margin at 1×, 2× or 3× (within Phoenix's limit for the market). Capital is the size plus the size ÷ leverage: $2,000 per $1,000 at 1×, $1,500 at 2×, $1,333 at 3×.
- **Scan** (`/scan`). Perp-to-perp funding routes across all 34 tracked venues: long the venue with the lower funding, short the one with the higher, on the same asset. Every route has at least one leg on a supported hedge venue (Phoenix, BULK, Pacifica or Backpack); routes between two other venues are never built. Each route shows both normalised rates, the spread per 8 hours, Gross APR per leg, a risk grade and why it is or isn't hedgeable. "Hedgeable only" keeps routes whose two legs are tradeable with fresh, ranked data and at least $100k open interest and 24h volume. Scan needs no Jupiter spot token. Trades open on the venues; there is no one-click execution.
- **Portfolio** (`/portfolio`). Each open position led by its return on capital, with funding earned, fees, net PnL, net delta, leverage, liquidation price, distance to liquidation and margin health; anything held without a short, with the way to finish or undo it; idle Phoenix margin with a Withdraw button. Close takes two signatures, short first. The totals (return on capital and funding earned) cover open positions only; the hourly equity chart shows missing hours as gaps. History lists opens, closes, sales back to USDC and funding payments with Solscan links for each step.
- **Data & methodology** (`/methodology`). Every source, formula and threshold, with worked examples.

Every CoinGecko check is tagged "via CoinGecko" where it shows:
- **Will it last:** Phoenix funding against the market median of the ranked non-Solana venues for the same coin (each venue's interval normalised, at least 3 venues). An exact 0 rate counts as no reading, because CoinGecko reports 0 for venues that don't publish funding. Within ±50%: "Market-wide · likely to last"; above 2×: "Phoenix only · may fade fast".
- **Exit liquidity:** reserves of the spot token's top Solana pools. Thin under $250k, or when the hedge is over 1% of it.
- **Entry basis:** Phoenix's mark against CoinGecko's spot price, as "Entry basis ±X% ≈ N days of funding"; flagged when the short starts below spot by more than 2 days of funding.
- **Stock peg** (stocks and ETFs): the xStocks token against CoinGecko's price of the stock; flagged over 1%.

## How the numbers are calculated

Every number on screen comes from one file, [`src/lib/math.ts`](src/lib/math.ts), and each function there has unit tests in [`src/lib/math.test.ts`](src/lib/math.test.ts). The main formulas:

| Number | Formula |
|---|---|
| Hourly rate | venue rate per funding interval ÷ hours in that market's interval (1, 4 or 8h; read per market where a venue varies it) |
| Funding APR | hourly rate × 24 × 365 |
| You earn per day | amount × hourly rate × 24 |
| Fees | Phoenix taker fee × 2 + Phoenix bid-ask spread + what a $1,000 Jupiter buy-and-sell round trip loses |
| Break-even | fees ÷ earnings per day |
| Net APR | (7 days of earnings − fees) ÷ amount × 365 ÷ 7 |
| Return on capital | (7 days of funding − fees) ÷ capital × 365 ÷ 7; capital is the spot + the same in USDC margin |
| Market median | median funding APR of the ranked non-Solana venues for the coin, one market per venue (its deepest) |
| Scan spread / 8h | (short hourly rate − long hourly rate) × 8; long is the lower rate, short the higher |
| Scan Gross APR | spread per 8h × 1,095: gross funding a year on one leg's notional. Both legs need margin, so at 1× the return on total capital is about half, before fees, slippage, borrowing and collateral |
| Scan fees | both legs' taker fee to open and close (4 trades) on $1,000 a leg |
| Scan basis | (short price − long price) ÷ long price, per coin with contract multipliers (1000BONK, kPEPE) removed; only when both contracts trade at $10 or more, as CoinGecko rounds prices to 2 decimals |
| Entry basis in days | \|mark − spot\| ÷ spot ÷ (hourly rate × 24) |
| Net PnL (Portfolio) | spot value − spot cost + short PnL + funding − fees |
| Net delta (Portfolio) | spot tokens − short size, and its dollar value at Jupiter's spot price |

Earn also uses `math.ts` to size each step:
- **Short size:** the token actually received in step 1, in Phoenix's contract units, rounded down to whole lots.
- **Price limits:** 1% from the mark on the short, 1% slippage on the swap.
- **Compute and network fee:** each transaction's compute-unit and loaded-data limits are what the simulation used plus about 15%, and the network fee is worked out from that limit.
- **Leverage:** capital = size + size ÷ leverage, and return on capital, per $1,000 a day and the liquidation price are recomputed at the leverage chosen.

The whole test suite (`npm run test`) also covers the CoinGecko checks, grading, the transaction builder, the hedge flow, recording and Portfolio, against recorded API and RPC responses in [`src/lib/__fixtures__`](src/lib/__fixtures__).

## Risk grades

Each hedge gets four checks ([`src/lib/grades.ts`](src/lib/grades.ts), tested in `grades.test.ts`), plus the four CoinGecko checks above ([`src/lib/hedge-checks.ts`](src/lib/hedge-checks.ts)):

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
  CJ[cron-job.org, hourly] -->|/api/cron/snapshot| V
  GH[GitHub Actions, :41 backup] -->|/api/cron/snapshot| V
```

- **Vercel (Next.js App Router, serverless).** Pages render on the server. API routes:
  - `/api/hedge/open/spot`, `/api/hedge/open/short`, `/api/hedge/close/short`, `/api/hedge/close/spot` and `/api/hedge/withdraw` each build and check one step's transaction.
  - `/api/hedge/simulate` is the last check before signing.
  - `/api/hedges` records each confirmed step, read from the chain.
  - `/api/portfolio` serves the Portfolio page.
  - `/api/rpc` forwards a fixed list of Solana RPC methods, so the RPC URL never reaches the browser.

  Nothing runs in the background and nothing is written to disk.
- **Turso (libSQL).** Holds:
  - funding snapshots and 7-day funding history
  - per-market funding intervals (and MEXC and Phoenix per-market fees) for 18 venues
  - the last 168 hourly rates of every other venue's market on an asset a Solana venue lists
  - Jupiter spot quotes
  - recorded hedges, closes and hourly portfolio equity
  - per-IP rate limits
- **Hourly cron.** cron-job.org calls `/api/cron/snapshot` every hour, and GitHub Actions ([`.github/workflows/snapshot.yml`](.github/workflows/snapshot.yml)) calls it at minute 41 as a backup (GitHub's schedule is best effort). Both authenticate with `CRON_SECRET`. The first run to finish an hour records it (`cron_runs`); later calls that hour return `{ skipped: true }`, and every write is keyed by the hour, so two runs never store an hour twice. A run that misses the other venues' hour leaves it for the backup. Each run does six things:
  - stores every Solana perp's funding rate, from the venues' own APIs
  - reads every per-market funding interval (18 venues)
  - tops up 7 days of hourly funding from the four Solana venues
  - records this hour's rate of every other venue's market on an asset a Solana venue lists (table `funding_weeks`, written in batches)
  - records the equity of wallets with open hedges
  - quotes a batch of Phoenix markets' spot tokens on Jupiter

  The route creates its tables on first run and keeps eight days of funding data. It runs in `fra1` (`vercel.json`) because Binance and Bybit refuse US requests.
- **CI** runs lint, typecheck, tests and build on every push, and gitleaks scans each commit for secrets.

## Safety

- **Non-custodial.** FundFlow never holds keys or funds. Your wallet signs; the server only builds unsigned transactions and reads public data. API keys and the RPC URL stay on the server.
- **One signer, explicit limits.** The wallet is the only signer. Every transaction sets its compute-unit limit, priority fee and loaded-account-data limit.
- **Checked before you sign.** Before the preview, the server checks:
  - your USDC and SOL
  - that Phoenix has activated the wallet
  - that the transaction fits Solana's limits (1,232 bytes, 64 accounts)
  - that it succeeds in a simulation

  Right before the wallet opens, the exact transaction is simulated again with `sigVerify: false` and `replaceRecentBlockhash: true`, after checking that its own blockhash is still valid. If that fails, the reason is shown and the wallet is never asked; a failing Jupiter pool is routed around on Try again.
- **Each step all or nothing.** Every transaction is one simple step on one protocol:
  - The short must fill completely within 1% of the mark.
  - The swap must stay within 1% of its quote.
  - The close's buy-back is reduce-only, so it can only shrink the position.

  If a step fails, that transaction fails and changes nothing except its network fee. A step that fails after the first one landed leaves the coin unhedged, and FundFlow shows it with Retry and Sell back (or Keep it) until it's resolved.
- **Sign, then send.** The wallet is only asked to `signTransaction`. FundFlow sends the signed transaction through its own RPC with preflight checks on, then waits for confirmation before reporting success.
- **Records come from the chain.** Portfolio and History are built from the confirmed transaction and Phoenix's record of the fill, not from anything the browser reports.
