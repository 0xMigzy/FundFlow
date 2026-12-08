@AGENTS.md

# FundFlow

Solana funding-rate hedge scanner (Next.js App Router, TypeScript, Tailwind, shadcn/ui). Hosted on Vercel, data in Turso.

Checks (CI runs all four): `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`.

## Rules

- **Design:** the UI must match `design/Main.dc.html` 1:1 at 1440px and 390px, in light and dark mode.
- **No fake data:** never use mock, sample or hard-coded market data. The numbers in the design are placeholders. If real data isn't available, show an empty or loading state.
- **Secrets:** API keys live only in server code and `.env` files. Never import them in client components, never log them, never commit them.
- **Math:** every number shown comes from `src/lib/math.ts` and has a unit test.
- **Attribution:** every screen showing CoinGecko data keeps the footer "Data by CoinGecko API · Built on Solana".
- **Accessibility (phone included):** touch targets at least 44px, text contrast WCAG AA, respect `prefers-reduced-motion`.
- **Hosting:** Vercel serverless — no long-running processes and no local files at runtime. Data goes in Turso; scheduled work is an API route called by an external cron.
- **Logos:** venue and coin logos come from the CoinGecko API, not from the design.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues on `0xMigzy/FundFlow`, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
