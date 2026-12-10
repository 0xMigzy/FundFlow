# FundFlow

FundFlow lets you earn staking + funding on SOL without betting on price, in one Solana transaction.

**Live:** [fundflow-sol.vercel.app](https://fundflow-sol.vercel.app) · Built for the CoinGecko Long Tail hackathon on Superteam Earn.

**Mainnet proof** (opened and closed from the live site, one wallet signature each):
- Open: [2mcGkoXr…cayz3525U on Solscan](https://solscan.io/tx/2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U) — bought 0.1615 SOL on Jupiter for 10 USDC, deposited 10 USDC on Phoenix and shorted 0.16 SOL at $61.95 (9 Dec 2026 14:17 UTC).
- Close: [2kFuvtva…Uadqrxzga1R on Solscan](https://solscan.io/tx/2kFuvtvaZxYpyQZ5bYRnLpcgtbTepKwcFiUaWXaFPw4Cb86QfE9Tp6KvCXd8BxFHc35M1AiSSdJeNUadqrxzga1R) — sold the SOL for 10.15 USDC, bought the short back at $62.90 (reduce-only) and withdrew 9.75 USDC from Phoenix (9 Dec 2026 15:05 UTC).
- Staked hedge (JitoSOL margin): open and close links follow after its mainnet test.

## What it does

Perpetual futures pay funding every hour. When a perp trades above spot, shorts get paid. A hedge holds a short and an equal long, so price moves cancel out; what's left is the funding, plus staking when the long is a staked SOL token. Price-neutral isn't risk-free: funding can flip, and venues or tokens can fail.

- **Earn** (`/`). The best Staked hedge first, then the best hedges by type of coin, where funding is highest and the day's biggest moves. Return on capital leads every card.
- **Hedges** (`/hedges`). Buy a coin's Solana token on Jupiter and short the same dollar amount on Phoenix, opened in one transaction. Return on capital leads each row, with funding APR, net APR, staking and a risk grade in the details, and a recommended minimum size where fees stay under 25% of 30 days of earnings.
  - **Standard hedge** (any coin): USDC margin for the short; ties up about twice the hedge size.
  - **Staked hedge** (behind `NEXT_PUBLIC_EFFICIENT_HEDGE`, JitoSOL first, hSOL after its own test): the staked token goes straight to Phoenix as margin for a SOL short, plus a USDC top-up for Phoenix's haircut. It ties up the spot plus the top-up and earns staking. Until the mainnet test passes it shows its estimates, marked "Opens after mainnet test", and can't be signed.
- **Portfolio** (`/portfolio`). Each open hedge led by its return on capital, with funding earned, staking earned, fees, net PnL, net delta and margin health in the details; close both legs in one transaction. History lists opens, closes and funding payments with Solscan links. Closing pays no Phoenix withdrawal fee: FundFlow uses Phoenix's fee-free withdrawal.
- **Data & methodology** (`/methodology`). Every source, formula and threshold, with worked examples.

Every CoinGecko check is tagged "via CoinGecko" where it shows:
- **Will it last:** Phoenix funding against the market median of the ranked non-Solana venues for the same coin (each venue's interval normalised, at least 3 venues). Within ±50%: "Market-wide · likely to last"; above 2×: "Phoenix only · may fade fast".
- **Exit liquidity:** reserves of the spot token's top Solana pools. Thin under $250k, or when the hedge is over 1% of it.
- **Entry basis:** Phoenix's mark against CoinGecko's spot price, as "Entry basis ±X% ≈ N days of funding"; flagged when the short starts below spot by more than 2 days of funding.
- **Stock peg** (stocks and ETFs): the xStocks token against CoinGecko's price of the stock; flagged over 1%.
- **Staked hedges add** the margin token's peg to SOL × the stake pool's rate (flagged over 0.5%), its 30-day staking yield (from its price ratio to SOL) and its exit liquidity.

## How CoinGecko API is used

All market data is fetched on the server (`src/lib/coingecko.ts`) and cached; the key never reaches the browser. Every data screen keeps the footer "Data by CoinGecko API · Built on Solana", linked to the CoinGecko API with its logo, as CoinGecko's [attribution guide](https://brand.coingecko.com/resources/attribution-guide) asks.

| Endpoint | What it powers | Screen |
|---|---|---|
| `/derivatives` | Funding rate of every perp on the non-Solana venues, and price, open interest, 24h volume and bid-ask spread of every perp; stored hourly by the cron for 24-hour changes, "Funding flipped" and the hourly rates Advanced grades come from | Earn, Hedges, Advanced, Portfolio (next funding payment), header (venue count, data age) |
| `/derivatives/exchanges` | Venue logos | Earn, Hedges, Advanced, Data & methodology |
| `/coins/markets` | Coin names and logos; the largest coins per category (Meme, DeFi, AI…) | Earn, Hedges, Advanced, footer (Solana logo) |
| `/coins/{id}/market_chart` | 30 days of daily prices: a staked token's staking yield from its price ratio to SOL | Hedges, hedge dialog (Staked hedge) |
| `/coins/list?include_platform=true` | Each coin's Solana mint, the token a hedge buys on Jupiter | Hedges, Portfolio |
| `/simple/price` | SOL and USDC prices to value the connected wallet; spot and margin-token prices for the entry-basis and peg checks | Header wallet button, Hedges, hedge dialog, Portfolio (peg) |
| `/rwas/markets` | Names, logos and prices of tokenised stocks and ETFs, for the stock peg check | Hedges, Advanced |
| `/onchain/networks/solana/tokens/{mint}/pools` | Reserves of each spot and margin token's top Solana pools: exit liquidity | Hedges, hedge dialog |
| `/onchain/wallets/{address}/balances` | The connected wallet's tokens, for hedging what you hold | Earn |

Other sources: Phoenix (funding intervals, fees, the short, the wallet's position, fills and funding history, the collateral registry), Jupiter (spot round-trip costs, swaps, token prices), the Solana venues' own APIs (7-day hourly funding history; CoinGecko has no funding history), the stake pools (exchange rates), and 18 venues' public APIs for per-market funding intervals. Checked intervals, fees and sources per venue are in `src/lib/venues.ts` and on `/methodology`.

## How Solana is used

- **Jupiter** buys the spot leg (SOL, a staked SOL token or any coin's Solana token) and sells it on close.
- **Phoenix** holds the short. For a Staked hedge the staked token itself is Phoenix spot collateral (margin) for the short, with a small USDC top-up for its haircut; haircut, caps, oracle and status are read live from Phoenix's collateral registry.
- **JitoSOL / hSOL** earn staking while they back the short; the short is sized to the token × its stake pool's exchange rate.
- **One v0 transaction** opens both legs (and another closes them), using FundFlow's address lookup table so it fits Solana's 1,232-byte limit. If any instruction fails, none take effect.
- **Simulate before sign:** the exact transaction is simulated before the preview and again right before the wallet opens; the wallet is the only signer and only signs.

## Screenshots

| Earn | Hedge dialog |
|---|---|
| ![Earn](docs/screenshots/earn.png) | ![Hedge dialog](docs/screenshots/hedge-dialog.png) |

| Portfolio | Advanced |
|---|---|
| ![Portfolio](docs/screenshots/portfolio.png) | ![Advanced](docs/screenshots/advanced.png) |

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
| `NEXT_PUBLIC_PHOENIX_LUT` | Address of FundFlow's Phoenix lookup table; the Hedge button only appears once it is set |
| `NEXT_PUBLIC_EFFICIENT_HEDGE` | `1` builds Staked (margin-token) and hold hedges; leave unset in production until the mainnet test passes. Until then they show their estimates, marked "Opens after mainnet test" |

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

## How the numbers are calculated

Every number on screen comes from one file, [`src/lib/math.ts`](src/lib/math.ts), and each function there has unit tests in [`src/lib/math.test.ts`](src/lib/math.test.ts). The main formulas:

| Number | Formula |
|---|---|
| Hourly rate | venue rate per funding interval ÷ hours in that market's interval (1, 4 or 8h; read per market where a venue varies it) |
| Funding APR | hourly rate × 24 × 365 |
| You earn per day | amount × hourly rate × 24 |
| Fees (Hedges) | Phoenix taker fee × 2 + Phoenix bid-ask spread + what a $1,000 Jupiter buy-and-sell round trip loses |
| Break-even | fees ÷ earnings per day |
| Net APR | (7 days of earnings − fees) ÷ amount × 365 ÷ 7 |
| Return on capital | (7 days of funding + staking − fees) ÷ capital × 365 ÷ 7; capital is spot + USDC margin (standard), spot + haircut top-up (efficient), or the size on each leg (Advanced) |
| Market median | median funding APR of the ranked non-Solana venues for the coin, one market per venue (its deepest) |
| Entry basis in days | \|mark − spot\| ÷ spot ÷ (hourly rate × 24) |
| Peg gap | token price ÷ (underlying price × exchange rate) − 1 |
| Efficient hedge | top-up = spot × haircut; short = LST amount × stake-pool rate, to the nearest lot; staking yield = (LST/SOL now ÷ 30 days ago − 1) × 365 ÷ 30 |
| Spread (Advanced) | short venue APR − long venue APR |
| Net APR (Advanced) | (7 days of spread − both legs' taker fees to open and close) ÷ size × 365 ÷ 7 |
| Net PnL (Portfolio) | spot value − spot cost + short PnL + funding − fees |
| Net delta (Portfolio) | spot tokens − short size, and its dollar value at Jupiter's spot price |

A one-click hedge also uses `math.ts` to size itself:
- **Short size:** the amount at Phoenix's mark price, rounded down to whole lots. The preview shows what that rounding leaves unhedged.
- **Price limits:** 1% from the mark on the short, 1% slippage on the swap.
- **Compute and network fee:** the transaction's compute limit is what the simulation used × 1.5, and the network fee is worked out from that limit.

The whole test suite (`npm run test`, 34 files) also covers the CoinGecko checks, the efficient hedge, grading, the transaction builder, the hedge flow, recording and Portfolio, against recorded API and RPC responses in [`src/lib/__fixtures__`](src/lib/__fixtures__).

## Risk grades

Each hedge gets four checks ([`src/lib/grades.ts`](src/lib/grades.ts), tested in `grades.test.ts`), and hedges on Hedges get the four CoinGecko checks above ([`src/lib/hedge-checks.ts`](src/lib/hedge-checks.ts)):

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
- **Hourly cron.** cron-job.org calls `/api/cron/snapshot` every hour, and GitHub Actions ([`.github/workflows/snapshot.yml`](.github/workflows/snapshot.yml)) calls it at minute 41 as a backup (GitHub's schedule is best effort). Both authenticate with `CRON_SECRET`. The first run to finish an hour records it (`cron_runs`); later calls that hour return `{ skipped: true }`, and every write is keyed by the hour, so two runs never store an hour twice. A run that misses the other venues' hour leaves it for the backup. Each run does six things:
  - stores every Solana perp's funding rate, from the venues' own APIs
  - reads every per-market funding interval (18 venues)
  - tops up 7 days of hourly funding from the three Solana venues
  - records this hour's rate of every other venue's market that can pair with them (table `funding_weeks`, written in batches)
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

  Right before the wallet opens, the exact transaction is simulated again with `sigVerify: false` and its own blockhash. If that fails, the reason is shown and the wallet is never asked.
- **All or nothing.** Opening and closing are each one transaction:
  - The short must fill completely within 1% of the mark.
  - The swap must stay within 1% of its quote.
  - The close's buy-back is reduce-only, so it can only shrink the position.

  If any part fails, the whole transaction fails and nothing changes except the network fee.
- **Sign, then send.** The wallet is only asked to `signTransaction`. FundFlow sends the signed transaction through its own RPC with preflight checks on, then waits for confirmation before reporting success.
- **Records come from the chain.** Portfolio and History are built from the confirmed transaction and Phoenix's record of the fill, not from anything the browser reports.

## Also included: Advanced (perp + perp)

For experienced traders, at `/advanced` (33 venues, one leg always on Solana). The three Solana venues (Phoenix, BULK, Backpack) are paired with each other and with 15 CEXs and 15 perp DEXs. Two markets pair only when CoinGecko gives them the same coin id (or RWA id for stocks); a ticker match alone is never enough. For each coin, the screen shows the best pair with its spread, net APR and return on capital after both venues' taker fees, the price difference and a risk grade; pairs over 100% spread APR show "Check before trading". A venue picker (Solana, CEX, Perp DEX) chooses which venues to pair. You place these trades on the venues.

