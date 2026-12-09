# FundFlow

Scan Solana perp venues (Phoenix, Pacifica and BULK) for funding-rate hedges: Phoenix shorts hedged with Jupiter spot, and perp-perp spreads across the three venues, ranked by net yield.

Work in progress — built from 1 December 2026 for the Superteam Long Tail hackathon.

## Setup

Copy `.env.example` to `.env.local` and fill it in. Market data comes from the CoinGecko API (`COINGECKO_API_KEY`), spot prices from Jupiter (`JUPITER_API_KEY`; optional, without it quotes are rate-limited), and funding history lives in Turso (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`).

Wallets connect through Solana's wallet adapter (Wallet Standard; Mobile Wallet Adapter on Android). The browser's Solana connection talks only to `/api/rpc`, which forwards a fixed list of JSON-RPC methods (balances, history, sending and simulating signed transactions) to `SOLANA_RPC_URL`, rate-limited per IP in Turso. The RPC URL stays on the server.

### One-click Phoenix hedges

Spot + perp rows get a Hedge button once `NEXT_PUBLIC_PHOENIX_LUT` is set. It builds one v0 transaction: a Jupiter swap (Swap V2 `/build`), a USDC deposit to Phoenix and a full-fill market short of the same size (Rise SDK). `POST /api/hedge` checks it (wallet activated on Phoenix, USDC and SOL, ≤ 1,232 bytes and ≤ 64 accounts, a passing simulation) before the wallet is asked to sign. Right before the wallet opens, `POST /api/hedge/simulate` simulates the exact transaction again (`sigVerify: false`, its own blockhash) and only a pass opens it; failures are logged. Every transaction has one signer (the wallet) and explicit compute-unit and loaded-account-data limits (simulated × 1.5 and × 1.2). The wallet only signs (`signTransaction`); the browser sends it through `/api/rpc` with preflight on.

Each confirmed open or close is recorded from its signature (`POST /api/hedges`): spot quantity and cost from the transaction, the short's fill from Phoenix's trade history. Turso tables `hedges`, `hedge_closes`, and `portfolio_snapshots` (equity per wallet, written by the hourly cron). Portfolio (`GET /api/portfolio`) pairs them with the wallet's live Phoenix state and Jupiter prices; Close hedge (`POST /api/hedge/close`) unwinds both legs in one transaction with the same checks as opening.

The transaction only fits with a lookup table of Phoenix's accounts. To create it, run `npm run dev`, open `/dev/lut` (development only), connect the wallet that should own the table and sign the transactions there; then put the address it shows in `.env.local` and the Vercel project as `NEXT_PUBLIC_PHOENIX_LUT` and redeploy. When Phoenix lists new markets, build again on `/dev/lut` to add their accounts.

### Funding history

Point an external cron at the snapshot route once an hour (`.github/workflows/snapshot.yml` does this):

```sh
curl --max-time 280 -H "Authorization: Bearer $CRON_SECRET" https://<your-deployment>/api/cron/snapshot
```

Each run:

- stores every Solana perp's funding rate (for "Biggest moves today" and the "Funding flipped" flag);
- tops up the last 7 days of hourly funding per market for risk grades, from the Phoenix, Pacifica and BULK APIs. A fresh database fills over a few runs; until a market has 7 days it shows "Building history";
- after answering, quotes a batch of Phoenix markets' spot tokens on Jupiter (a $1,000 round trip, plus Jupiter's verification of the mint). Spot + perp only lists markets whose token passes these checks; see Data & methodology.

The route creates its tables on first run and keeps eight days of data.
