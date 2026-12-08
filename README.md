# FundFlow

Scan Solana perp venues for funding-rate hedges: spot-perp and perp-perp carry, ranked by net yield.

Work in progress — built from 1 December 2026 for the Superteam Long Tail hackathon.

## Setup

Copy `.env.example` to `.env.local` and fill it in. Market data comes from the CoinGecko API (`COINGECKO_API_KEY`), spot prices from Jupiter (`JUPITER_API_KEY`; optional, without it quotes are rate-limited), and funding history lives in Turso (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`).

### Funding history

"Biggest moves today" compares funding rates with a snapshot from 24 hours earlier. Point an external cron at the snapshot route once an hour:

```sh
curl -H "Authorization: Bearer $CRON_SECRET" https://<your-deployment>/api/cron/snapshot
```

The route creates its table on first run and keeps eight days of hourly snapshots.
