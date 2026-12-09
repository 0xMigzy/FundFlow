# FundFlow

Scan Solana perp venues (Phoenix, Pacifica and BULK) for funding-rate hedges: Phoenix shorts hedged with Jupiter spot, and perp-perp spreads across the three venues, ranked by net yield.

Work in progress — built from 1 December 2026 for the Superteam Long Tail hackathon.

## Setup

Copy `.env.example` to `.env.local` and fill it in. Market data comes from the CoinGecko API (`COINGECKO_API_KEY`), spot prices from Jupiter (`JUPITER_API_KEY`; optional, without it quotes are rate-limited), and funding history lives in Turso (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`).

Wallets connect through Solana's wallet adapter (Wallet Standard; Mobile Wallet Adapter on Android). The browser's Solana connection talks only to `/api/rpc`, which forwards a fixed list of JSON-RPC methods (balances, history, sending and simulating signed transactions) to `SOLANA_RPC_URL`, rate-limited per IP in Turso. The RPC URL stays on the server.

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
