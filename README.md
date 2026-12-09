# FundFlow

Find Phoenix funding hedges against the market median, then open and close them in one wallet signature.

**Live:** [fundflow-sol.vercel.app](https://fundflow-sol.vercel.app) · Built for the CoinGecko Long Tail hackathon on Superteam Earn.

## What it does

Perpetual futures pay funding every hour. When a perp trades above spot, shorts get paid. A hedge holds a short and an equal long, so price moves cancel out and the funding is what's left. FundFlow does one hedge end to end: buy a coin on Jupiter, short it on Phoenix.

1. **Find (CoinGecko + Phoenix).** Spot + perp lists every Phoenix market whose Solana token passes Jupiter's checks, ranked by net APR after fees over a 7-day hold, with a risk grade. Each row and the hedge preview show "Market median X% APR across N venues · CoinGecko" and how many points Phoenix is above or below it. The median comes from the other 33 venues' CoinGecko funding rates. Discover shows the top Spot + perp picks, where funding is highest by type of coin, and the day's biggest moves, all on Phoenix and each with the market median.
2. **Hedge (Jupiter + Phoenix, one transaction).** The Hedge button builds one transaction that swaps USDC for the token on Jupiter, deposits margin on Phoenix and opens the short. It lands whole or not at all.
3. **Track (Portfolio).** Each open hedge shows funding earned, fees, net PnL, net delta, margin health and when fees are paid back. Close hedge unwinds both legs in one transaction too. History lists opens, closes and funding payments with Solscan links.

**Data & methodology** (`/methodology`) lists every source, formula and threshold, with worked examples.

## Proof: a real hedge on mainnet

Opened and closed from the live site with one wallet signature each:

| | Transaction | What happened |
|---|---|---|
| Open, 9 Dec 2026 14:17 UTC | [2mcGkoXr…cayz3525U](https://solscan.io/tx/2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U) | Bought 0.1615 SOL on Jupiter for 10 USDC, deposited 10 USDC on Phoenix and shorted 0.16 SOL at $61.95 |
| Close, 9 Dec 2026 15:05 UTC | [2kFuvtva…Uadqrxzga1R](https://solscan.io/tx/2kFuvtvaZxYpyQZ5bYRnLpcgtbTepKwcFiUaWXaFPw4Cb86QfE9Tp6KvCXd8BxFHc35M1AiSSdJeNUadqrxzga1R) | Sold the SOL for 10.15 USDC, bought the short back at $62.90 (reduce-only) and withdrew 9.75 USDC from Phoenix; the position had earned $0.000112 of funding |

Each transaction has the wallet as its only signer. If any instruction fails, none of them take effect.

## CoinGecko endpoints and where they show

All market data is fetched on the server with the CoinGecko Pro API (`src/lib/coingecko.ts`) and cached. Every screen that shows it has the footer "Data by CoinGecko API · Built on Solana".

| Endpoint | Used for | Screens |
|---|---|---|
| `/derivatives` (Phoenix) | Price, open interest, 24h volume and bid-ask spread of every Phoenix perp, refreshed every 2 minutes | Discover, Spot + perp, Portfolio (next funding payment), header ("Phoenix live", data age) |
| `/derivatives` (the 33 other venues) | Funding rates behind the market median, refreshed every 10 minutes | Discover, Spot + perp, hedge preview |
| `/derivatives` (stored hourly by the cron) | Each other venue's hourly rate on the coins Phoenix lists (the market median's inputs) | Stored in Turso |
| `/derivatives/exchanges` | Venue logos | Discover, Data & methodology |
| `/coins/markets` | Coin names, logos and categories (Meme, DeFi, AI…) | Discover, Spot + perp, footer (Solana logo) |
| `/rwas/markets` | Names and logos of tokenised stocks and ETFs | Discover, Spot + perp |
| `/coins/list?include_platform=true` | Each coin's Solana mint, which is the token Spot + perp buys on Jupiter | Spot + perp, Portfolio (which token a recorded hedge holds) |
| `/simple/price` | SOL and USDC prices, to value the connected wallet | Header wallet button |

How the market median is built (`src/lib/benchmark.ts`, tested in `benchmark.test.ts`):
- **Source:** CoinGecko's Analyst API, which reports full precision for most venues.
- **Same unit:** each rate is turned into an hourly rate with its market's own funding interval. Markets whose interval FundFlow can't verify are left out.
- **One venue, one rate:** each venue counts once, at its deepest market (highest open interest).
- **Minimum:** the median needs at least 3 venues; with fewer it is hidden.
- **Precision:** Lighter, Lighter (Robinhood Chain) and Extended round their own hourly rates to 0.0001% (±0.44% APR), and the median uses them as reported.

Other sources:
- **Phoenix:** current funding at full precision (every 2 minutes) and the 7-day hourly history behind risk grades (CoinGecko has no funding history); funding intervals and per-market fees; the short side of a hedge; and the wallet's position, fills and funding history.
- **Jupiter:** spot round-trip costs, swap instructions and token prices.
- **17 other venues that set funding intervals per market:** read hourly from each venue's public API. Every venue's checked interval and source are in `src/lib/venues.ts` and on `/methodology`.

## How the numbers are calculated

Every number on screen comes from one file, [`src/lib/math.ts`](src/lib/math.ts), and each function there has unit tests in [`src/lib/math.test.ts`](src/lib/math.test.ts). The main formulas:

| Number | Formula |
|---|---|
| Hourly rate | venue rate per funding interval ÷ hours in that market's interval (1, 4 or 8h; read per market where a venue varies it) |
| Funding APR | hourly rate × 24 × 365 |
| Market median | median of the other venues' funding APRs, one market per venue (its deepest) |
| Phoenix against the median | Phoenix funding APR − market median, in percentage points |
| You earn per day | amount × hourly rate × 24 |
| Fees (Spot + perp) | Phoenix taker fee × 2 + Phoenix bid-ask spread + what a $1,000 Jupiter buy-and-sell round trip loses |
| Break-even | fees ÷ earnings per day |
| Net APR | (7 days of earnings − fees) ÷ amount × 365 ÷ 7 |
| Net PnL (Portfolio) | spot value − spot cost + short PnL + funding − fees |
| Net delta (Portfolio) | spot tokens − short size, and its dollar value at Jupiter's spot price |

A one-click hedge also uses `math.ts` to size itself:
- **Short size:** the amount at Phoenix's mark price, rounded down to whole lots. The preview shows what that rounding leaves unhedged.
- **Price limits:** 1% from the mark on the short, 1% slippage on the swap.
- **Compute and network fee:** the transaction's compute limit is what the simulation used × 1.5, and the network fee is worked out from that limit.

The whole test suite (`npm run test`, 27 files) also covers the market median, grading, the transaction builder, the hedge flow, recording and Portfolio, against recorded API and RPC responses in [`src/lib/__fixtures__`](src/lib/__fixtures__).

## Risk grades

Each hedge gets four checks ([`src/lib/grades.ts`](src/lib/grades.ts), tested in `grades.test.ts`):

1. **Steady funding:** over the last 7 days, shorts were paid in at least 90% of hours, and the APR's standard deviation was under 20 percentage points.
2. **Liquidity:** at least $100K open interest and $100K of 24h volume, and a bid-ask spread under 0.10% where CoinGecko reports one.
3. **Quick break-even:** fees are earned back within 5 days.
4. **No warning flags:** not a tokenised stock or ETF while the US market is closed.

**A** passes all four, **B** fails one, **C** fails two or more. A market without 7 days of history shows "Building history" instead of a grade.

## Architecture

```mermaid
flowchart LR
  B[Browser + wallet] -->|pages, /api/*| V[Next.js on Vercel]
  V --> CG[CoinGecko API]
  V --> PX[Phoenix API]
  V --> J[Jupiter API]
  V --> P2[Venue interval APIs]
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
  - Phoenix funding snapshots and its 7-day funding history
  - per-market funding intervals for 18 venues (and Phoenix's per-market fees)
  - the last 168 hourly rates of every other venue's market on a coin Phoenix lists
  - Jupiter spot quotes
  - recorded hedges, closes and hourly portfolio equity
  - per-IP rate limits
- **GitHub Actions, hourly** ([`.github/workflows/snapshot.yml`](.github/workflows/snapshot.yml)). Calls `/api/cron/snapshot` at one minute past every hour, authenticated with `CRON_SECRET`. Each run does six things:
  - stores every Phoenix perp's funding rate, from Phoenix's own API
  - reads every per-market funding interval (18 venues)
  - tops up 7 days of hourly funding from Phoenix
  - records this hour's rate of every other venue's market on a coin Phoenix lists (table `funding_weeks`, written in batches)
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
