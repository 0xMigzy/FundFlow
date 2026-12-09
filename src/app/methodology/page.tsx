import type { Metadata } from "next";
import { Suspense } from "react";

import { VenueTable, VenueTableWithLogos } from "@/components/methodology/venue-table";
import { PageHeading } from "@/components/page-heading";
import { BENCHMARK_MIN_VENUES } from "@/lib/benchmark";
import {
  BREAK_EVEN_MAX_DAYS,
  GRADE_LABEL,
  LIQUIDITY_MAX_SPREAD_PERCENT,
  LIQUIDITY_MIN_OPEN_INTEREST_USD,
  LIQUIDITY_MIN_VOLUME_24H_USD,
  STEADY_HISTORY_HOURS,
  STEADY_MAX_APR_STDDEV,
  STEADY_MIN_POSITIVE_SHARE,
} from "@/lib/grades";
import { HISTORY_HOURS, HISTORY_MIN_HOURS } from "@/lib/history";
import { HEDGE_SLIPPAGE_BPS, MAX_TRANSACTION_ACCOUNTS, MAX_TRANSACTION_BYTES } from "@/lib/hedge-tx";
import {
  aprDifferencePoints,
  bpsOfUsd,
  breakEvenDays,
  dailyFundingUsd,
  formatCompactUsd,
  formatDays,
  formatDecimalDays,
  formatInteger,
  formatPercent,
  formatPoints,
  formatUsd,
  fundingAprFromHourlyRate,
  fundingOverDaysUsd,
  hourlyRateFromPercent,
  median,
  netApr,
} from "@/lib/math";
import { SPOT_PRICE_MAX_DEVIATION } from "@/lib/scanner-model";
import { SPOT_QUOTE_MAX_AGE_SECONDS } from "@/lib/spot-quotes";
import { BENCHMARK_VENUES, HOLD_DAYS, SPOT_PERP_SIZE_USD } from "@/lib/venues";

export const metadata: Metadata = { title: "Data & methodology" };

const CARD = "rounded-[14px] border bg-card p-6 shadow-sm max-sm:p-5";
const H2 = "mb-1 text-lg font-semibold";
const LEAD = "mb-4 text-sm text-muted-foreground";

// Worked examples: round, hypothetical inputs (not market data), run through the same math as the app.
const EXAMPLE = {
  hourlyRate: 0.00006,
  feesBps: 43,
  /** Other venues' funding APRs on the same coin. */
  otherAprs: [0.0876, 0.1752, 0.2628, 0.3504],
};

/** The step Lighter, Lighter (Robinhood Chain) and Extended round their own hourly funding rates to, in percent. */
const VENUE_ROUNDING_PERCENT = 0.0001;

function workedExamples() {
  const { hourlyRate, feesBps, otherAprs } = EXAMPLE;
  const amount = SPOT_PERP_SIZE_USD;
  const daily = dailyFundingUsd(amount, hourlyRate);
  const fees = bpsOfUsd(amount, feesBps);
  const days = breakEvenDays(fees, daily) ?? 0;
  const week = fundingOverDaysUsd(amount, hourlyRate, HOLD_DAYS);
  const rate = formatPercent(hourlyRate, { decimals: 4 });
  const hold = formatInteger(HOLD_DAYS);
  const intervalHours = 8;
  const perInterval = hourlyRate * 100 * intervalHours;
  const phoenixApr = fundingAprFromHourlyRate(hourlyRate);
  const medianApr = median(otherAprs) ?? 0;
  const gap = aprDifferencePoints(phoenixApr, medianApr);
  return [
    {
      term: "Hourly rate",
      formula: "rate per funding interval ÷ hours in the interval",
      plain:
        "Each venue quotes funding per its own funding interval: 1, 4 or 8 hours, sometimes different for each market. FundFlow turns every rate into an hourly rate with that market's own interval before comparing it with Phoenix's. Where a venue sets the interval per market, FundFlow reads it from the venue every hour and leaves a market out until it's known.",
      example: `${formatPercent(perInterval / 100, { decimals: 4 })} per ${formatInteger(intervalHours)}h ÷ ${formatInteger(intervalHours)} = ${formatPercent(
        hourlyRateFromPercent(perInterval, intervalHours),
        { decimals: 4 }
      )} an hour`,
    },
    {
      term: "Funding APR",
      formula: "hourly rate × 24 × 365",
      plain: "The hourly funding rate shown as a yearly figure.",
      example: `${rate} × 24 × 365 ≈ ${formatPercent(phoenixApr)} a year`,
    },
    {
      term: "Market median",
      formula: "median of the other venues' funding APRs",
      plain: `The middle of what the other venues pay shorts on the same coin, one market per venue (its deepest), from CoinGecko. Shown only with at least ${formatInteger(BENCHMARK_MIN_VENUES)} venues.`,
      example: `${otherAprs.map((a) => formatPercent(a)).join(", ")} → ${formatPercent(medianApr)}`,
    },
    {
      term: "Phoenix against the median",
      formula: "Phoenix funding APR − market median, in percentage points",
      plain: "How much more (or less) Phoenix pays shorts than the typical venue right now.",
      example: `${formatPercent(phoenixApr)} − ${formatPercent(medianApr)} = ${formatPoints(gap)} ${gap >= 0 ? "above" : "below"}`,
    },
    {
      term: "You earn per day",
      formula: "amount × hourly rate × 24",
      plain: "Funding paid to your short in one day.",
      example: `${formatUsd(amount)} × ${rate} × 24 ≈ ${formatUsd(daily)}`,
    },
    {
      term: "Fees",
      formula: "Phoenix taker fee × 2 + Phoenix spread + Jupiter round trip",
      plain:
        "Everything a Spot + perp hedge costs to get in and out, in basis points: Phoenix's taker fee to open and close, its bid-ask spread, and what buying and selling the coin on Jupiter loses.",
      example: `${formatInteger(feesBps)} bps on ${formatUsd(amount)} = ${formatUsd(fees)}`,
    },
    {
      term: "Break-even",
      formula: "fees ÷ earnings per day",
      plain: "How long until funding has paid back your fees.",
      example: `${formatUsd(fees)} ÷ ${formatUsd(daily)} ≈ ${formatDecimalDays(days)}`,
    },
    {
      term: "Net APR",
      formula: `(${hold} days of earnings − fees) ÷ amount × 365 ÷ ${hold}`,
      plain: `What you keep over a ${hold}-day hold, as a yearly figure.`,
      example: `(${formatUsd(week)} − ${formatUsd(fees)}) ÷ ${formatUsd(amount)} × 365 ÷ ${hold} ≈ ${formatPercent(
        netApr({ amountUsd: amount, hourlyRate, feesUsd: fees, holdDays: HOLD_DAYS })
      )}`,
    },
  ];
}

const benchmarkVenueCount = formatInteger(BENCHMARK_VENUES.length);
/** One-click hedges are on once FundFlow's Phoenix lookup table is configured. */
const ONE_CLICK = Boolean(process.env.NEXT_PUBLIC_PHOENIX_LUT);
const SOURCES = [
  {
    name: "Phoenix API",
    endpoint: "/v1/markets/stats/latest",
    use: "The current funding rate of every Phoenix market, at Phoenix's full precision",
    refresh: "Every 2 minutes",
  },
  {
    name: "CoinGecko API",
    endpoint: "/derivatives (Phoenix)",
    use: "Every Phoenix perp: price, open interest, 24h volume and bid-ask spread (and its funding rate if Phoenix's API doesn't answer)",
    refresh: "Every 2 minutes",
  },
  {
    name: "CoinGecko API",
    endpoint: `/derivatives (${benchmarkVenueCount} other venues)`,
    use: "The other venues' funding rates behind the market median (Analyst plan, full precision for most venues)",
    refresh: "Every 10 minutes",
  },
  {
    name: "Venue APIs",
    endpoint: "Funding interval lists (Phoenix and 17 other venues)",
    use: "Each market's funding interval where a venue sets it per market, and Phoenix's per-market taker fee",
    refresh: "Hourly",
  },
  {
    name: "CoinGecko API",
    endpoint: "/derivatives/exchanges",
    use: "Venue logos",
    refresh: "Daily",
  },
  {
    name: "CoinGecko API",
    endpoint: "/coins/markets · /rwas/markets",
    use: "Coin and stock names, logos and categories (Meme, DeFi, AI…)",
    refresh: "Hourly to daily",
  },
  {
    name: "CoinGecko API",
    endpoint: "/coins/list",
    use: "Each coin's Solana mint for the spot side; stocks and ETFs use their xStocks token",
    refresh: "Daily",
  },
  {
    name: "Jupiter",
    endpoint: "Swap API /order · Tokens API /search",
    use: `For each Phoenix market's spot token: what buying ${formatUsd(SPOT_PERP_SIZE_USD)} and selling it straight back would lose, the price paid, and whether Jupiter verifies the mint`,
    refresh: "Hourly, a batch of markets at a time",
  },
  ...(ONE_CLICK
    ? [
        {
          name: "Jupiter",
          endpoint: "Swap API /build",
          use: "A live quote and the swap instructions for a one-click hedge",
          refresh: "When you open a hedge, again every 30 seconds",
        },
        {
          name: "Phoenix API",
          endpoint: "/v1/trader/state · mark price",
          use: "Whether your wallet can trade on Phoenix, and the short's price limit",
          refresh: "When you open a hedge",
        },
        {
          name: "Phoenix API",
          endpoint: "/v1/trader/state · trades-history · positions · funding-history",
          use: "Your hedge's short: size, entry, PnL, funding, liquidation price and margin health, plus its fills and funding payments for History",
          refresh: "Every minute on Portfolio",
        },
        {
          name: "Jupiter",
          endpoint: "Price API v3",
          use: "What your hedges' spot tokens are worth now",
          refresh: "Every minute on Portfolio",
        },
      ]
    : []),
  {
    name: "Phoenix API",
    endpoint: "/v1/funding/{symbol}/rates",
    use: `Hourly funding for the last ${formatInteger(HISTORY_HOURS / 24)} days, for risk grades (CoinGecko has no funding history)`,
    refresh: "Hourly",
  },
  {
    name: "CoinGecko API",
    endpoint: "/simple/price",
    use: "SOL and USDC prices, to value your wallet balance",
    refresh: "Every 2 minutes",
  },
  {
    name: "Solana RPC",
    endpoint: "getBalance · getTokenAccountsByOwner",
    use: "Your wallet's SOL and USDC balances, once connected (FundFlow only reads your public address)",
    refresh: "Every minute while connected",
  },
  {
    name: "FundFlow snapshots",
    endpoint: "Phoenix and CoinGecko rates, stored hourly",
    use: "24-hour funding changes and the Funding flipped flag; and each other venue's hourly rate on the coins Phoenix lists, the market median's inputs",
    refresh: "Hourly",
  },
];

const historyDays = formatInteger(STEADY_HISTORY_HOURS / 24);
const CHECKS = [
  {
    name: "Steady funding",
    text: `shorts were paid in at least ${formatPercent(STEADY_MIN_POSITIVE_SHARE, { decimals: 0 })} of the last ${historyDays} days' hours, and the rate swung by under ${formatPercent(STEADY_MAX_APR_STDDEV, { decimals: 0 })} APR (standard deviation), so today's rate isn't a one-off spike.`,
  },
  {
    name: "Liquidity",
    text: `at least ${formatCompactUsd(LIQUIDITY_MIN_OPEN_INTEREST_USD)} open interest and ${formatCompactUsd(LIQUIDITY_MIN_VOLUME_24H_USD)} of 24h volume, and a bid-ask spread under ${formatPercent(LIQUIDITY_MAX_SPREAD_PERCENT / 100, { decimals: 2 })} where CoinGecko reports one.`,
  },
  { name: "Quick break-even", text: `fees are earned back within ${formatDays(BREAK_EVEN_MAX_DAYS)}.` },
  {
    name: "No warning flags",
    text: "not a tokenised stock or ETF while the US market is closed, when prices can jump at the open.",
  },
];

const GRADES = [
  { grade: "A", rule: "passes all four", className: "bg-grade-a-bg text-grade-a" },
  { grade: "B", rule: "one issue", className: "bg-grade-b-bg text-grade-b" },
  { grade: "C", rule: "two or more", className: "bg-grade-c-bg text-grade-c" },
] as const;

export default function MethodologyPage() {
  const formulas = workedExamples();
  return (
    <section aria-labelledby="method-title" className="flex max-w-[920px] flex-col gap-5">
      <div>
        <div className="mb-1.5">
          <PageHeading id="method-title">Data &amp; methodology</PageHeading>
        </div>
        <p className="text-muted-foreground">
          Where every number in FundFlow comes from, how it is worked out, and what it can&apos;t tell you.
        </p>
      </div>

      <section aria-labelledby="method-flow" className={CARD}>
        <h2 id="method-flow" className={H2}>
          Find, hedge, track
        </h2>
        <p className={LEAD}>
          One strategy: buy a coin on Jupiter and short the same amount on Phoenix. Price moves cancel out, so what&apos;s
          left is the funding shorts are paid every hour.
        </p>
        <ol className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-3">
          <li className="flex flex-col gap-1.5 rounded-[10px] border px-4 py-3.5">
            <h3 className="font-semibold">1. Find: CoinGecko + Phoenix</h3>
            <p className="text-sm text-muted-foreground">
              Phoenix&apos;s funding on every market, next to the market median from CoinGecko across up to{" "}
              {benchmarkVenueCount} other venues. Spot + perp ranks hedges by net APR after fees for a{" "}
              {formatInteger(HOLD_DAYS)} day hold, with a risk grade.
            </p>
          </li>
          <li className="flex flex-col gap-1.5 rounded-[10px] border px-4 py-3.5">
            <h3 className="font-semibold">2. Hedge: Jupiter + Phoenix, one transaction</h3>
            <p className="text-sm text-muted-foreground">
              The spot buy on Jupiter, the margin deposit and the short on Phoenix go in one transaction your wallet signs
              once. It lands whole or not at all.
            </p>
          </li>
          <li className="flex flex-col gap-1.5 rounded-[10px] border px-4 py-3.5">
            <h3 className="font-semibold">3. Track: Portfolio</h3>
            <p className="text-sm text-muted-foreground">
              Funding earned, fees, net PnL, net delta and margin health for each hedge, and Close hedge to unwind both
              legs in one transaction.
            </p>
          </li>
        </ol>
      </section>

      <section aria-labelledby="method-markets" className={CARD}>
        <h2 id="method-markets" className={H2}>
          Supported markets and token eligibility
        </h2>
        <p className={LEAD}>Spot + perp shows a Phoenix market, crypto or TradFi, only when all of these hold:</p>
        <ul className="mb-4 flex list-disc flex-col gap-1.5 pl-5">
          <li>Shorts are being paid: the market&apos;s funding rate is positive.</li>
          <li>
            CoinGecko lists a Solana mint for the coin. Stocks and ETFs use their xStocks token; anything without a
            Solana token is left out.
          </li>
          <li>Jupiter lists that exact mint as verified and not suspicious. Tokens are matched by mint address, not ticker.</li>
          <li>
            A Jupiter quote to buy {formatUsd(SPOT_PERP_SIZE_USD)} of that mint and sell it back is under{" "}
            {formatInteger(SPOT_QUOTE_MAX_AGE_SECONDS / 3600)} hours old.
          </li>
          <li>
            The price that quote paid is within {formatPercent(SPOT_PRICE_MAX_DEVIATION, { decimals: 0 })} of
            Phoenix&apos;s price at the same moment, so the token tracks the same asset as the perp.
          </li>
        </ul>
        <p className="text-sm text-muted-foreground">Markets that fail a check are left out, not estimated.</p>
      </section>

      <section aria-labelledby="method-median" className={CARD}>
        <h2 id="method-median" className={H2}>
          Market median
        </h2>
        <p className={LEAD}>
          Next to Phoenix&apos;s rate, FundFlow shows what the rest of the market pays shorts on the same coin: &ldquo;Market
          median X% APR across N venues · CoinGecko&rdquo;, and how many points Phoenix is above or below it.
        </p>
        <ul className="mb-4 flex list-disc flex-col gap-1.5 pl-5 text-sm">
          <li>
            <b className="font-semibold">Source.</b> The CoinGecko API (Analyst plan, full precision for most venues) gives the
            funding of every perp on the {benchmarkVenueCount} venues below, refreshed every 10 minutes. Phoenix&apos;s own rate
            comes from Phoenix&apos;s API every 2 minutes and isn&apos;t part of the median.
          </li>
          <li>
            <b className="font-semibold">Same unit.</b> Every rate is turned into an hourly rate with its market&apos;s own funding
            interval before the median is taken. A market whose interval FundFlow can&apos;t verify is left out, never assumed.
          </li>
          <li>
            <b className="font-semibold">One venue, one rate.</b> Where a venue lists the coin more than once, its deepest market
            (highest open interest) counts. Stocks are matched by CoinGecko&apos;s asset id, or by their base symbol where a venue
            writes it differently (AAPL.US is AAPL).
          </li>
          <li>
            <b className="font-semibold">Enough venues.</b> The median needs at least {formatInteger(BENCHMARK_MIN_VENUES)} venues;
            with fewer it isn&apos;t shown.
          </li>
          <li>
            <b className="font-semibold">Precision.</b> Lighter, Lighter (Robinhood Chain) and Extended round their own hourly
            funding rates to {formatPercent(VENUE_ROUNDING_PERCENT / 100, { decimals: 4 })} (±
            {formatPercent((VENUE_ROUNDING_PERCENT / 100 / 2) * 24 * 365, { decimals: 2 })} APR); the median uses their rates as
            they report them.
          </li>
        </ul>
        <Suspense fallback={<VenueTable logos={{}} />}>
          <VenueTableWithLogos />
        </Suspense>
      </section>

      <section aria-labelledby="method-sources" className={CARD}>
        <h2 id="method-sources" className={H2}>
          Where the data comes from
        </h2>
        <p className={LEAD}>
          Market data is from the CoinGecko API and Phoenix, with spot costs from Jupiter and funding intervals from the
          venues. Your balances come from your wallet&apos;s public address.
        </p>
        <div role="region" aria-label="Data sources" tabIndex={0} className="relative overflow-x-auto">
          <table className="table-cards table-cards-flat w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr className="border-b text-left">
                <th scope="col" className="py-2.5 pr-2 font-medium whitespace-nowrap">
                  Source
                </th>
                <th scope="col" className="px-2 py-2.5 font-medium whitespace-nowrap">
                  What we use it for
                </th>
                <th scope="col" className="py-2.5 pl-2 text-right font-medium whitespace-nowrap">
                  Refreshed
                </th>
              </tr>
            </thead>
            <tbody>
              {SOURCES.map((s) => (
                <tr key={s.endpoint} className="border-t">
                  <td className="row-full py-3 pr-2 align-top">
                    <div className="font-medium">{s.name}</div>
                    <div className="font-mono text-xs text-muted-foreground">{s.endpoint}</div>
                  </td>
                  <td data-label="What we use it for" className="row-full px-2 py-3 align-top text-muted-foreground">
                    {s.use}
                  </td>
                  <td data-label="Refreshed" className="row-full py-3 pl-2 text-right align-top whitespace-nowrap">
                    {s.refresh}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="method-math" className={CARD}>
        <h2 id="method-math" className={H2}>
          How the numbers are worked out
        </h2>
        <p className={LEAD}>
          Each example uses round, hypothetical numbers: {formatUsd(SPOT_PERP_SIZE_USD)} per side and funding of{" "}
          {formatPercent(EXAMPLE.hourlyRate, { decimals: 4 })} an hour.
        </p>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] gap-3">
          {formulas.map((f) => (
            <div key={f.term} className="flex flex-col gap-1.5 rounded-[10px] border px-4 py-3.5">
              <dt className="font-semibold">{f.term}</dt>
              <dd className="rounded-lg bg-muted px-2.5 py-2 font-mono text-[13px]">{f.formula}</dd>
              <dd className="text-sm text-muted-foreground">{f.plain}</dd>
              <dd className="text-[13px]">
                <span className="text-muted-foreground">Example: </span>
                {f.example}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="method-grades" className={CARD}>
        <h2 id="method-grades" className={H2}>
          Risk grades
        </h2>
        <p className={LEAD}>Every hedge gets four checks. The grade is how many it passes.</p>
        <ul className="mb-4 flex list-disc flex-col gap-1.5 pl-5">
          {CHECKS.map((c) => (
            <li key={c.name}>
              <b className="font-semibold">{c.name}:</b> {c.text}
            </li>
          ))}
        </ul>
        <div className="mb-4 flex flex-wrap gap-2.5">
          {GRADES.map((g) => (
            <span key={g.grade} className={`rounded-lg px-2.5 py-1 text-[13px] font-medium ${g.className}`}>
              {g.grade} · {GRADE_LABEL[g.grade]}: {g.rule}
            </span>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">
          <b className="font-semibold text-foreground">Building history.</b> A market needs at least{" "}
          {formatInteger(HISTORY_MIN_HOURS)} of the last {formatInteger(HISTORY_HOURS)} hourly rates before it gets a
          grade; nothing is filled in or estimated. Phoenix publishes its funding history, and FundFlow tops it up every
          hour.
        </p>
      </section>

      <section aria-labelledby="method-execution" className={CARD}>
        <h2 id="method-execution" className={H2}>
          What you can do in FundFlow today
        </h2>
        <ul className="mt-2 flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">
          <li>
            <b className="font-semibold text-foreground">Find and compare hedges.</b> Spot + perp and Discover update
            from live market data every few minutes.
          </li>
          {ONE_CLICK && (
            <li>
              <b className="font-semibold text-foreground">Hedge in one click on Phoenix.</b> For a wallet Phoenix has
              activated, Hedge builds one transaction that buys the coin on Jupiter, deposits the same amount of USDC as
              Phoenix margin and shorts the same dollar size. You sign once. The short must fill completely within{" "}
              {formatPercent(HEDGE_SLIPPAGE_BPS / 10_000, { decimals: 0 })} of the mark price and the swap within{" "}
              {formatPercent(HEDGE_SLIPPAGE_BPS / 10_000, { decimals: 0 })} of its quote; otherwise the whole
              transaction fails and nothing changes. Before your wallet is asked, FundFlow checks your USDC and SOL,
              that the transaction fits Solana&apos;s limits ({formatInteger(MAX_TRANSACTION_BYTES)} bytes,{" "}
              {formatInteger(MAX_TRANSACTION_ACCOUNTS)} accounts) and that it succeeds in a simulation; right before
              your wallet opens, it simulates the exact transaction once more and stops there if it would fail. Your
              wallet is the only signer, and it only signs: FundFlow sends the transaction itself.
            </li>
          )}
          {ONE_CLICK && (
            <li>
              <b className="font-semibold text-foreground">Track and close your hedges.</b> Portfolio pairs each hedge&apos;s
              Phoenix short with the spot it bought, read from the transaction that opened it, and shows the funding
              earned, fees, net PnL, net delta and margin health; equity is recorded every hour. Close hedge sells the
              spot on Jupiter, buys the short back reduce-only and withdraws its margin in one transaction, with the same
              checks as opening.
            </li>
          )}
          <li>
            <b className="font-semibold text-foreground">Open the trade on Phoenix.</b> Trade ↗ opens the market on Phoenix in
            a new tab, where you place the short with your own wallet.
            {ONE_CLICK ? "" : " You buy the spot leg on Jupiter yourself."}
          </li>
          <li>
            <b className="font-semibold text-foreground">See your balances.</b> Connecting a wallet shows its SOL and USDC
            balances; FundFlow only reads your public address.
          </li>
        </ul>
      </section>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] gap-4">
        <section aria-labelledby="method-limits" className={CARD}>
          <h2 id="method-limits" className={H2}>
            Risks and limits
          </h2>
          <ul className="mt-2 flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">
            <li>
              <b className="font-semibold text-foreground">Funding can flip.</b> If shorts start paying longs, the hedge
              loses money until you close it.
            </li>
            <li>
              <b className="font-semibold text-foreground">Liquidation risk.</b> The perp side uses margin. A sharp
              price rise can liquidate it unless you rebalance.
            </li>
            <li>
              <b className="font-semibold text-foreground">Rates are estimates.</b> APRs are based on past rates and are
              not a promise of future returns.
            </li>
            <li>
              <b className="font-semibold text-foreground">Thin books.</b> Markets under{" "}
              {formatCompactUsd(LIQUIDITY_MIN_OPEN_INTEREST_USD)} open interest or{" "}
              {formatCompactUsd(LIQUIDITY_MIN_VOLUME_24H_USD)} of 24h volume are flagged Thin book. Fees are measured on{" "}
              {formatUsd(SPOT_PERP_SIZE_USD)}, so larger trades on them can cost more than shown.
            </li>
            <li>
              <b className="font-semibold text-foreground">Venue risk.</b> Phoenix or Jupiter can pause, change fees or go down.
            </li>
          </ul>
        </section>
        <section aria-labelledby="method-safety" className={CARD}>
          <h2 id="method-safety" className={H2}>
            Your safety
          </h2>
          <ul className="mt-2 flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">
            <li>
              <b className="font-semibold text-foreground">You approve every trade</b> in your own wallet.
            </li>
            <li>
              <b className="font-semibold text-foreground">FundFlow can never withdraw.</b> Money only leaves through
              the venue&apos;s own site.
            </li>
            <li>
              <b className="font-semibold text-foreground">No keys stored.</b> FundFlow never sees your seed phrase or
              private keys.
            </li>
            <li>
              <b className="font-semibold text-foreground">Not financial advice.</b> FundFlow shows data and tools; the
              decisions are yours.
            </li>
          </ul>
        </section>
      </div>
      <p className="text-[13px] text-muted-foreground">Methodology v1 · worked examples use round, hypothetical numbers.</p>
    </section>
  );
}
