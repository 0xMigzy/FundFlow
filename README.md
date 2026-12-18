# FundFlow

FundFlow helps you earn funding payments on Solana without betting on the price. It opens a price-neutral hedge in one transaction: buy a coin on Jupiter and short it on Phoenix. Before you sign, it checks both legs with CoinGecko data.

[Live demo](https://fundflow-sol.vercel.app) · [Video](https://youtu.be/PFnNg9HQ238) · [Methodology](https://fundflow-sol.vercel.app/methodology)

Built for CoinGecko's Long Tail hackathon on Superteam Earn, from 8 Dec 2026.

## Real transactions

Hedges opened and closed on mainnet from the live site. Each took one wallet signature.

**Current version.** Both legs go in one atomic transaction:
- Open: [4i69BC4H…qHWQh5WL on Solscan](https://solscan.io/tx/4i69BC4H2ZY42MMW19MeKDXCfiEELsonefC7sEmXY1m8z9tEdiMKoQKWPaxHYBz64s8DiYFGo23raVc3qHWQh5WL). Bought 0.1702 SOL ($9.66) on Jupiter and shorted 0.17 SOL-PERP on Phoenix at 2× (14 Dec 2026, 16:50 UTC).
- Close: [61cmZjgy…TJF4pqHY on Solscan](https://solscan.io/tx/61cmZjgymdT5WvGFtvaTEduKfp5DMpAzMh3gaQGFnpRxusfP3MpHc2bsphfqNGFgwtqvQGCxhksH1Bo7TJF4pqHY). Bought the short back on Phoenix (reduce-only), withdrew 4.75 USDC of margin and sold the SOL on Jupiter (14 Dec 2026, 16:51 UTC).

**Earlier version, 9 Dec 2026.** Made before the current atomic build:
- Open: [2mcGkoXr…cayz3525U on Solscan](https://solscan.io/tx/2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U). Bought 0.1615 SOL on Jupiter for 10 USDC, deposited 10 USDC on Phoenix and shorted 0.16 SOL at $61.95 (14:17 UTC).
- Close: [2kFuvtva…Uadqrxzga1R on Solscan](https://solscan.io/tx/2kFuvtvaZxYpyQZ5bYRnLpcgtbTepKwcFiUaWXaFPw4Cb86QfE9Tp6KvCXd8BxFHc35M1AiSSdJeNUadqrxzga1R). Sold the SOL for 10.15 USDC, bought the short back at $62.90 (reduce-only) and withdrew 9.75 USDC from Phoenix (15:05 UTC).

The 9 Dec pair is also listed under Real transactions on [`/methodology`](https://fundflow-sol.vercel.app/methodology).

## Tech stack

- **Front end:** Next.js (App Router), React, TypeScript, Tailwind CSS, shadcn/ui
- **Solana:** Wallet Adapter (Wallet Standard), Solana Kit and web3.js, Jupiter (spot leg), Phoenix through its Rise SDK (short leg), Helius RPC
- **Data:** CoinGecko API, Turso (libSQL), Zod
- **Hosting:** Vercel (serverless), with an hourly snapshot cron and GitHub Actions as its backup
- **Quality:** Vitest, ESLint, GitHub Actions CI, gitleaks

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
  CR[Crontab on FundFlow's server, hourly] -->|/api/cron/snapshot| V
  GH[GitHub Actions, :17 and :41 backup] -->|/api/cron/snapshot| V
```

The browser talks only to the Next.js app. The server fetches market data, builds each hedge as one unsigned transaction and proxies the Solana RPC; the wallet is the only signer. Hourly snapshots of funding rates go to Turso. More in [Architecture in detail](#architecture-in-detail).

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
| `NEXT_PUBLIC_PHOENIX_LUT` | Address of FundFlow's Phoenix lookup table; required to open and close hedges (Earn's Review hedge button only appears once it is set) |

To fill a local database, call the cron route a few times. Risk grades need 7 days of history, so a fresh database shows "Collecting history" at first.

```sh
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/snapshot
```

Earn builds its hedge transactions with a lookup table of Phoenix's accounts, which keeps them within Solana's size limits. To create one:
1. Open `/dev/lut`; it only exists in development.
2. Connect the wallet that should own the table and sign the transactions there.
3. Set the address it shows as `NEXT_PUBLIC_PHOENIX_LUT`.

When Phoenix lists new markets, repeat this to add their accounts.

CI runs these four checks: `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`.

## How CoinGecko API is used

All market data is fetched on the server (`src/lib/coingecko.ts`) and cached; the key never reaches the browser. Every data screen keeps the footer "Data by CoinGecko API · Built on Solana", linked to the CoinGecko API with its logo, as CoinGecko's [attribution guide](https://brand.coingecko.com/resources/attribution-guide) asks.

| Endpoint | What it powers | Screen |
|---|---|---|
| `/derivatives` | Funding rate of every perp on the non-Solana venues. Price, open interest, 24h volume and bid-ask spread of every perp. The cron stores it hourly for the "Turned negative in the last day" warning and for other venues' hourly rates on assets a Solana venue lists | Earn, Scan, Portfolio (next funding payment) |
| `/derivatives/exchanges` | Venue logos | Earn, Data & methodology |
| `/coins/markets` | Coin names and logos; the largest coins per category (Meme, DeFi, AI…) | Earn, Scan, footer (Solana logo) |
| `/coins/list?include_platform=true` | Each coin's Solana mint, the token a hedge buys on Jupiter | Earn, Portfolio |
| `/simple/price` | SOL and USDC prices to value the connected wallet; spot prices for the entry-basis check | Header wallet button, Earn, Earn dialog |
| `/rwas/markets` | Names, logos and prices of tokenised stocks and ETFs, for the stock peg check | Earn, Scan |
| `/onchain/networks/solana/tokens/{mint}/pools` | Reserves of each spot token's top Solana pools, used as exit liquidity | Earn, Earn dialog |

Other sources: Phoenix (funding intervals, fees, the short, the wallet's position, fills and funding history), Jupiter (spot round-trip costs, swaps, token prices), the Solana venues' own APIs (7-day hourly funding history; CoinGecko has no funding history), and 18 venues' public APIs for per-market funding intervals. Checked intervals, fees and sources per venue are in `src/lib/venues.ts` and on `/methodology`.

## How Solana is used

- **Wallets:** Solana Wallet Adapter with Wallet Standard (Phantom, Solflare, Backpack; Mobile Wallet Adapter on Android); the user signs every transaction.
- **RPC:** Helius, proxied through `/api/rpc` so the key stays on the server.
- **Programs used:** FundFlow deploys no smart contract. Its transactions call:
  - Jupiter Aggregator v6: [`JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`](https://solscan.io/account/JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4), the spot leg.
  - Phoenix: [`EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`](https://solscan.io/account/EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih), the short.
  - Phoenix's Ember program: [`EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy`](https://solscan.io/account/EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy), which moves USDC margin in and out of Phoenix.
- **One transaction to open, one signature:** a single versioned (v0) transaction holds a Jupiter swap from USDC to the coin, a Phoenix USDC margin deposit (skipped when idle Phoenix margin already covers it) and a Phoenix market short that must fill completely within 1% of the mark. Both legs go in one transaction, so if any part fails, neither leg executes. A failed transaction can still cost its network fee.
- **One transaction to close:** buy the short back reduce-only, withdraw the hedge's margin and result from Phoenix, and sell the coin on Jupiter (capped at what the wallet holds), all in one transaction.
- **Sizing:** the short is the size entered at Phoenix's mark, rounded down to whole lots; the swap buys that notional of spot. A quote whose coins differ from the short by more than 2% (`MAX_HEDGE_MISMATCH`) is refused.
- **Lookup table and size:** the transactions use FundFlow's address lookup table of Phoenix accounts (`NEXT_PUBLIC_PHOENIX_LUT`, required for opening and closing). Jupiter routes are requested with `maxAccounts` stepping down 32 → 24 → 16 → 12, preferring direct routes, and a transaction is kept at 1,100 of Solana's 1,232 bytes so wallets' own checks pass.
- **Simulate before sign:** each transaction is simulated before the preview; on Sign it is rebuilt fresh and simulated once more (`sigVerify: false`) before the wallet opens. If that fails, the reason is shown and the wallet is never opened. The wallet is the only signer.
- **Withdraw idle margin:** Portfolio's separate Withdraw button moves idle Phoenix margin back to the wallet (one Phoenix transaction).
- **Older records:** hedges recorded by earlier versions still load. A coin an earlier hedge left without its short shows as "Not hedged" with one "Sell for USDC" action (one transaction).

## Screenshots

Taken from production with live data.

| | |
|---|---|
| ![Overview](docs/screenshots/overview.png)<br>Overview: the featured market that pays after fees. | ![Scan, Cash & carry](docs/screenshots/scan.png)<br>Scan, Cash & carry: Phoenix markets by net return after fees. |
| ![Earn](docs/screenshots/earn.png)<br>Earn: the market card and the hedge ticket. | ![Scan, Perp to perp](docs/screenshots/scan-perp.png)<br>Scan, Perp to perp: funding routes across 34 venues. |

## What it does

Perpetual futures pay funding every hour. When a perp trades above spot, shorts get paid. A hedge holds a short and an equal long, so price moves cancel out; what's left is the funding. Price-neutral isn't risk-free: funding can turn negative, and venues or tokens can fail.

FundFlow's pages follow one path, **Overview → Scan → Earn → Portfolio**. Each page also works on its own, and links keep the tab, market and filters:

- **Overview** (`/`). The landing page: what FundFlow does, the two strategies and how it works. No wallet needed. A live count shows how many markets pay after fees. The featured card shows:
  - the best Cash & carry market that pays after fees over the 7-day example (the first market Scan gives an Earn button, on fresh Phoenix data, no minimum APR);
  - if none does, the best Perp to perp route that meets the risk rules, with a View route button;
  - if neither, a line saying no market pays after fees right now.
- **Scan** (`/scan`), two tabs:
  - **Cash & carry** (`/scan?tab=carry`, the default). Lists every Phoenix market whose spot token Jupiter can trade and whose funding APR (7-day average) meets the minimum you set, 5% by default. Each row shows Funding APR, Est. Net ROC (yearly return on spot + margin after the round trip's fees, over a 7-day example at 1×), break-even, risk and the CoinGecko checks. A funding APR is earned on the short only; it is not the return on capital. Hedgeable only is on while at least one market passes the risk rules; when none does, it turns off and says so. **Earn** shows only on markets with a positive Est. Net ROC; the rest show **Details**. Watchlist stars are saved in this browser.
  - **Perp to perp** (`/scan?tab=perp`). View-only funding routes across all 34 tracked venues: long the venue with the lower funding, short the one with the higher, on the same asset. Every route has at least one leg on a supported hedge venue (Phoenix, BULK, Pacifica or Backpack). Routes between two other venues are never built. Each market shows its best route with a Gross APR (per leg, before fees) of at least 15% by default, both normalised rates, the spread per 8 hours, a risk grade and every other route with fees, liquidity and links to trade each leg on its venue. Routes above 100% Gross APR are hidden unless you turn on Show outliers, and are marked "Unusual rate, check the venue". There is no one-click execution.
- **Earn** (`/earn?coin=SOL`). One Cash & carry hedge. Without a market in the link, it opens the best market that pays after fees, or points back to Scan when none does. Buy the token on Jupiter, short it on Phoenix with USDC margin at 1×, 2× or 3× (capped by Phoenix's live leverage tiers for the market). Capital is the size plus the size ÷ leverage: $2,000 per $1,000 at 1×, $1,500 at 2×, $1,333 at 3×. The ticket shows fees, slippage tolerance and a 7-day example; **Review hedge** reruns the CoinGecko checks on fresh data and checks the Jupiter quote, price impact, wallet balances, Phoenix collateral and leverage, then a transaction review leads to one signature for both legs.
- **Portfolio** (`/portfolio`). Active and closed positions. Active: funding earned, both legs' price PnL, fees, unrealised net PnL, leverage, liquidation price and margin health; a coin an earlier hedge left without its short ("Not hedged", with Sell for USDC); idle Phoenix margin with a Withdraw button. Closed: realised net PnL (spot result + short result + funding − every fee), with funding marked pending until Phoenix reports it. Close is one transaction and one signature. **Share PnL** draws a 1200 × 630 card from those figures (dollar earnings, capital, time held and leverage can be hidden; never the wallet) to export as PNG, copy, or post on X with a caption. History lists opens, closes and funding payments with Solscan links and a CSV export.
- **Data & methodology** (`/methodology`). Every source, formula and threshold, with worked examples.

Every CoinGecko check is tagged "via CoinGecko" where it shows:
- **Will it last:** Phoenix funding against the market median of the ranked non-Solana venues for the same coin (each venue's interval normalised, at least 3 venues). An exact 0 rate counts as no reading, because CoinGecko reports 0 for venues that don't publish funding. Within ±50%: "Market-wide · likely to last"; above 2×: "Phoenix only · may fade fast".
- **Exit liquidity:** reserves of the spot token's top Solana pools. Flagged thin under $250k, or when the hedge is over 1% of it.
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

Earn also uses `math.ts` to size each hedge:
- **Short size:** the size entered ÷ Phoenix's mark, in Phoenix's contract units, rounded down to whole lots; the swap buys that notional (short × mark) of spot, refused if the quote is more than 2% off the short.
- **Price limits:** 1% from the mark on the short, 1% slippage on the swap.
- **Compute and network fee:** each transaction's compute-unit limit is what the simulation used plus 15%, with Jupiter's compute-unit price and a loaded-accounts-data limit, and the network fee is worked out from them.
- **Leverage:** capital = size + size ÷ leverage, and return on capital, per $1,000 a day and the liquidation price are recomputed at the leverage chosen.

The whole test suite (`npm run test`) also covers the CoinGecko checks, grading, the transaction builder, the hedge flow, recording and Portfolio, against recorded API and RPC responses in [`src/lib/__fixtures__`](src/lib/__fixtures__).

## Risk grades

Each hedge gets four checks ([`src/lib/grades.ts`](src/lib/grades.ts), tested in `grades.test.ts`), plus the four CoinGecko checks above ([`src/lib/hedge-checks.ts`](src/lib/hedge-checks.ts)):

1. **Steady funding:** over the last 7 days, shorts were paid in at least 90% of hours, and the APR's standard deviation was under 20 percentage points.
2. **Liquidity:** at least $100K open interest and $100K of 24h volume, and a bid-ask spread under 0.10% where CoinGecko reports one.
3. **Quick break-even:** fees are earned back within 5 days.
4. **No warning flags:** not a tokenised stock or ETF while the US market is closed.

**A** passes every check, **B** fails one, **C** fails two or more. The app shows them as Low risk, Elevated risk and High risk, with the reasons in one line ("High risk: thin book, market closed"). A market without 7 days of history shows "Collecting history (N of 168 h)" instead.

## Architecture in detail

- **Vercel (Next.js App Router, serverless).** Pages render on the server. API routes:
  - `/api/hedge` (open), `/api/hedge/close` and `/api/hedge/withdraw` each build and check one atomic transaction.
  - `/api/hedge/simulate` is the last check before signing.
  - `/api/hedges` records each confirmed open, close or withdrawal, read from the chain.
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
- **Hourly snapshots: a crontab on FundFlow's server; GitHub Actions as backup.** The crontab calls `/api/cron/snapshot` at the start of every hour, and GitHub Actions ([`.github/workflows/snapshot.yml`](.github/workflows/snapshot.yml)) calls it at minutes 17 and 41 as a backup (GitHub's schedule is best effort). Both authenticate with `CRON_SECRET`. A call answers `202 { started: true }` at once and runs the snapshot after responding (the run takes 1–2 minutes, longer than a scheduler should wait). The first run to finish an hour records it (`cron_runs`); later calls that hour return `{ skipped: true }`, and every write is keyed by the hour, so two runs never store an hour twice. A run that misses the other venues' hour leaves it for the backup. Every authorised call is logged in `cron_calls` (caller User-Agent, started / skipped / completed / failed, and the error), so a missed hour can be traced to its scheduler; a `started` with no `completed` or `failed` after it ran out of time. Each run does six things:
  - stores every Solana perp's funding rate, from the venues' own APIs
  - reads every per-market funding interval (18 venues)
  - tops up 7 days of hourly funding from the four Solana venues
  - records this hour's rate of every other venue's market on an asset a Solana venue lists (table `funding_weeks`, written in batches)
  - records the equity of wallets with open hedges
  - quotes a batch of Phoenix markets' spot tokens on Jupiter

  The route creates its tables on first run and keeps eight days of funding data. It runs in `fra1` (`vercel.json`) because Binance and Bybit refuse US requests.
- **CI** runs lint, typecheck, tests and build on every push, and gitleaks scans each commit for secrets.

## Roadmap (not live)

None of this is built yet. Everything above this section is live.

- Atomic position rebalancing.
- Dynamic leverage adjustments up to 5× where the venue supports it.
- Telegram alerts.
- Funding reversal alerts.
- Liquidation warnings.
- Automated position management.
- Research agent and MCP server for FundFlow's checks.

## Safety

- **Non-custodial.** FundFlow never holds keys or funds. Your wallet signs; the server only builds unsigned transactions and reads public data. API keys and the RPC URL stay on the server.
- **One signer, explicit limits.** The wallet is the only signer. Every transaction sets its compute-unit limit (simulation + 15%), compute-unit price (Jupiter's) and loaded-accounts-data limit.
- **Checked before you sign.** Before the preview, the server checks:
  - your USDC and SOL
  - that Phoenix has activated the wallet
  - that the transaction fits Solana's limits (1,232 bytes, 64 accounts)
  - that it succeeds in a simulation

  On Sign, the transaction is rebuilt fresh and the exact transaction is simulated again with `sigVerify: false` and `replaceRecentBlockhash: true`, after checking that its own blockhash is still valid. If that fails, the reason is shown and the wallet is never opened; on Try again the failing pool's DEX is excluded from the Jupiter route.
- **All or nothing.** Opening and closing are each one transaction:
  - The short must fill completely within 1% of the mark.
  - The swap must stay within 1% of its quote, and its coins within 2% of the short.
  - The close's buy-back is reduce-only, so it can only shrink the position.

  Both legs go in one transaction, so if any part fails, neither leg executes. A failed transaction can still cost its network fee.
- **Sign, then send.** The wallet is only asked to `signTransaction`. FundFlow sends the signed transaction through `/api/rpc` with preflight checks on, then waits for confirmation before reporting success. A signature that sat in the wallet for more than 30 seconds isn't sent. If a send's outcome is uncertain, FundFlow confirms its status on-chain before any retry, and a signature is never sent twice.
- **Structured logs.** `hedge.build`, `hedge.check` and `hedge.attempt` log each step's outcome without keys or full addresses.
- **Records come from the chain.** Portfolio and History are built from the confirmed transaction and Phoenix's record of the fill, not from anything the browser reports.
