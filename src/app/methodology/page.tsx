import type { Metadata } from "next";
import { Suspense } from "react";

import { DataSources } from "@/components/data-sources";
import { SnapshotHealthLine } from "@/components/methodology/snapshot-health";
import { VenueTable, VenueTableWithLogos } from "@/components/methodology/venue-table";
import { PageHeading } from "@/components/page-heading";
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
import { BENCHMARK_MIN_VENUES } from "@/lib/benchmark";
import {
  LASTING_BAND,
  MAX_BASIS_DAYS,
  MAX_EXIT_LIQUIDITY_SHARE,
  MAX_PEG_GAP,
  MIN_EXIT_LIQUIDITY_USD,
  PHOENIX_ONLY_RATIO,
} from "@/lib/hedge-checks";
import { HISTORY_HOURS, HISTORY_MIN_HOURS } from "@/lib/history";
import { MAX_HEDGE_MISMATCH } from "@/lib/hedge";
import { HEDGE_SLIPPAGE_BPS, MAX_TRANSACTION_ACCOUNTS } from "@/lib/hedge-tx";
import { solscanTransactionUrl, WALLET_MAX_MS } from "@/lib/hedge-flow";
import {
  bpsOfUsd,
  breakEvenDays,
  dailyFundingUsd,
  formatCompactUsd,
  formatDays,
  formatDecimalDays,
  formatInteger,
  formatPercent,
  formatUsd,
  fundingAprFromHourlyRate,
  HEDGE_TARGET_BYTES,
  fundingOverDaysUsd,
  hourlyRateFromPercent,
  netApr,
  returnOnCapital,
  MAX_HEDGE_LEVERAGE,
  MAX_TRANSACTION_BYTES,
  standardCapitalUsd,
} from "@/lib/math";
import { FUNDING_ROUNDING_PERCENT } from "@/lib/other-venues";
import { BASIS_MIN_CONTRACT_PRICE_USD, CONTRACT_MISMATCH_BASIS, ROUTE_SIZE_USD, SUPPORTED_VENUE_IDS } from "@/lib/scan-routes";
import { SPOT_PRICE_MAX_DEVIATION } from "@/lib/scanner-model";
import { SPOT_QUOTE_MAX_AGE_SECONDS } from "@/lib/spot-quotes";
import { EXAMPLE_HOLD_DAYS } from "@/lib/earn-view";
import { SOLANA_VENUES, SPOT_PERP_SIZE_USD, VENUES, venueById } from "@/lib/venues";

export const metadata: Metadata = { title: "Data & methodology" };

const SECTION = "border-t pt-6";
const H2 = "mb-1 text-lg font-semibold";
const LEAD = "mb-4 text-sm text-muted-foreground";

// Worked examples: round, hypothetical inputs (not market data), run through the same math as the app.
const EXAMPLE = {
  hourlyRate: 0.00006,
  feesBps: 43,
};

function workedExamples() {
  const { hourlyRate, feesBps } = EXAMPLE;
  const amount = SPOT_PERP_SIZE_USD;
  const daily = dailyFundingUsd(amount, hourlyRate);
  const fees = bpsOfUsd(amount, feesBps);
  const days = breakEvenDays(fees, daily) ?? 0;
  const week = fundingOverDaysUsd(amount, hourlyRate, EXAMPLE_HOLD_DAYS);
  const rate = formatPercent(hourlyRate, { decimals: 4 });
  const hold = formatInteger(EXAMPLE_HOLD_DAYS);
  const intervalHours = 8;
  const perInterval = hourlyRate * 100 * intervalHours;
  return [
    {
      term: "Hourly rate",
      formula: "rate per funding interval ÷ hours in the interval",
      plain:
        "Each venue quotes funding per its own funding interval: 1, 4 or 8 hours, sometimes different for each market. FundFlow turns every rate into an hourly rate with that market's own interval before comparing two venues. Where a venue sets the interval per market, FundFlow reads it from the venue every hour and leaves a market out until it's known.",
      example: `${formatPercent(perInterval / 100, { decimals: 4 })} per ${formatInteger(intervalHours)}h ÷ ${formatInteger(intervalHours)} = ${formatPercent(
        hourlyRateFromPercent(perInterval, intervalHours),
        { decimals: 4 }
      )} an hour`,
    },
    {
      term: "Funding APR",
      formula: "hourly rate × 24 × 365",
      plain: "The hourly funding rate shown as a yearly figure.",
      example: `${rate} × 24 × 365 ≈ ${formatPercent(fundingAprFromHourlyRate(hourlyRate))} a year`,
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
        "Everything a hedge costs to get in and out, in basis points: Phoenix's taker fee to open and close, its bid-ask spread, and what buying and selling the coin on Jupiter loses.",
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
      plain: `What you keep over a ${hold}-day hold, as a yearly figure. On Earn the hourly rate is the average of Phoenix's hourly payments over the last 7 days (or the hours stored so far, labelled with their span); the live rate shows as the next-hour estimate and isn't used in the yield. Earn's Hold toggle spreads the fees over 7, 30 or 90 days instead.`,
      example: `(${formatUsd(week)} − ${formatUsd(fees)}) ÷ ${formatUsd(amount)} × 365 ÷ ${hold} ≈ ${formatPercent(
        netApr({ amountUsd: amount, hourlyRate, feesUsd: fees, holdDays: EXAMPLE_HOLD_DAYS })
      )}`,
    },
    {
      term: "Return on capital",
      formula: `(${hold} days of funding − fees) ÷ capital × 365 ÷ ${hold}`,
      plain:
        "Net APR divides by the hedge size; this divides by everything it ties up: the spot plus the USDC margin, which is the size ÷ leverage (the same as the spot at 1×, half at 2×, a third at 3×).",
      example: `(${formatUsd(week)} − ${formatUsd(fees)}) ÷ ${formatUsd(standardCapitalUsd(amount))} × 365 ÷ ${hold} ≈ ${formatPercent(
        returnOnCapital({ fundingUsd: week, stakingUsd: 0, feesUsd: fees, capitalUsd: standardCapitalUsd(amount), holdDays: EXAMPLE_HOLD_DAYS }) ?? 0
      )}`,
    },
  ];
}

const venueCount = formatInteger(VENUES.length);
const solanaCount = formatInteger(SOLANA_VENUES.length);
const otherCount = formatInteger(VENUES.length - SOLANA_VENUES.length);
const solanaNames = SOLANA_VENUES.map((v) => v.name).join(" · ");
/** "Phoenix, BULK, Pacifica and Backpack". */
const supportedNames = (() => {
  const names = SUPPORTED_VENUE_IDS.map((id) => venueById(id)?.name ?? id);
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
})();
/** Earn signs on Phoenix once FundFlow's Phoenix lookup table is configured. */
const ONE_CLICK = Boolean(process.env.NEXT_PUBLIC_PHOENIX_LUT);
const SOURCES = [
  {
    name: "CoinGecko API",
    endpoint: "/derivatives",
    use: `Funding rates of the ${otherCount} non-Solana venues (Analyst plan, full precision for most venues), and prices, open interest, 24h volume and spread for every perp on all ${venueCount}`,
    refresh: "Every 30 seconds (Solana venues), 10 minutes (others)",
  },
  {
    name: "Solana venues' APIs",
    endpoint: solanaNames,
    use: `The current funding rate of every market on the ${solanaCount} Solana venues (CoinGecko supplies the other ${otherCount} venues' rates)`,
    refresh: "Every 30 seconds",
  },
  {
    name: "Venue APIs",
    endpoint: "Funding interval lists (18 venues)",
    use: "Each market's funding interval where a venue sets it per market, and MEXC's and Phoenix's per-market taker fees",
    refresh: "Hourly",
  },
  {
    name: "CoinGecko API",
    endpoint: "/derivatives/exchanges",
    use: "Venue names and logos",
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
    name: "Phoenix API",
    endpoint: "/exchange/markets",
    use: "Each Phoenix market's funding interval, to turn its rate into an hourly rate",
    refresh: "Hourly",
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
          use: "A live quote and the swap instructions for the Jupiter leg of each hedge transaction (the buy when you open, the sale when you close)",
          refresh: "When you open Earn or close, again every 30 seconds",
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
    name: "Venue APIs",
    endpoint: solanaNames,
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
    name: "CoinGecko API",
    endpoint: "/onchain/networks/solana/tokens/{mint}/pools",
    use: "Each spot token's top Solana pools: their reserves are the hedge's exit liquidity",
    refresh: "Every 10 minutes",
  },
  {
    name: "CoinGecko API",
    endpoint: "/simple/price · /rwas/markets",
    use: "Spot token prices for the entry basis, and each stock's RWA price for the xStocks peg",
    refresh: "Every 10 minutes",
  },
  {
    name: "Phoenix API",
    endpoint: "/v1/markets/stats/latest",
    use: "Each Phoenix market's mark price, for the entry basis",
    refresh: "Every 10 minutes",
  },
  {
    name: "Solana RPC",
    endpoint: "getBalance · getTokenAccountsByOwner",
    use: "Your wallet's SOL and USDC balances, once connected (FundFlow only reads your public address)",
    refresh: "Every minute while connected",
  },
  {
    name: "FundFlow snapshots",
    endpoint: "CoinGecko /derivatives, stored hourly",
    use: "The Funding flipped flag (each market's rate 24 hours ago), and the hourly rates of every other venue's market on an asset a Solana venue lists",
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

/** Earn's hedges get four more checks from CoinGecko, cached 10 minutes (src/lib/hedge-checks.ts). */
const COINGECKO_CHECKS = [
  {
    name: "Will it last",
    text: `Phoenix's funding against the market median for the same coin: the ranked non-Solana venues' rates, each turned into an hourly rate with its own market's interval, one market per venue, at least ${formatInteger(BENCHMARK_MIN_VENUES)} venues. A rate of exactly 0 counts as no reading and is left out, because CoinGecko reports 0 for venues that don't publish funding. Within ±${formatPercent(LASTING_BAND, { decimals: 0 })} of the median reads "Market-wide · likely to last"; above ${formatInteger(PHOENIX_ONLY_RATIO)}× reads "Phoenix only · may fade fast" and fails the check. Scan's Cash & carry tab shortens this to "Market-wide" (within the band or below the median), "Above most venues" (above the band) or "Unproven" (no median, or under 7 days of history).`,
  },
  {
    name: "Exit liquidity",
    text: `the reserves of the spot token's top Solana pools (CoinGecko onchain pools). Thin if under ${formatCompactUsd(MIN_EXIT_LIQUIDITY_USD)}, or if the hedge is over ${formatPercent(MAX_EXIT_LIQUIDITY_SHARE, { decimals: 0 })} of them.`,
  },
  {
    name: "Entry basis",
    text: `Phoenix's mark price against CoinGecko's price of the spot token, shown in days of funding. A short that starts below spot gives the gap back as prices converge; that fails the check when it's worth over ${formatDays(MAX_BASIS_DAYS)} of funding.`,
  },
  {
    name: "Stock peg",
    text: `stocks and ETFs only: the xStocks token against CoinGecko's price of the stock (its RWA price, which is every tokenised version together; CoinGecko has no exchange price for the stock itself). Fails over ${formatPercent(MAX_PEG_GAP, { decimals: 0 })} apart.`,
  },
];

const GRADES = [
  { grade: "A", rule: "passes every check" },
  { grade: "B", rule: "one issue" },
  { grade: "C", rule: "two or more" },
] as const;

/** Where each figure on FundFlow comes from, in one place; pages link here instead of labelling cells. */
const FIGURE_SOURCES = [
  { figure: "Funding rates", source: `${supportedNames} from their own APIs; every other venue from CoinGecko` },
  { figure: "Open interest, volume, prices, coin data, logos and the market median", source: "CoinGecko" },
  { figure: "Spot quotes and route costs", source: "Jupiter" },
  { figure: "Leverage tiers and margin rules", source: "Phoenix" },
] as const;

/** Real FundFlow transactions on mainnet, made with an earlier version of FundFlow (before the current atomic build). */
const REAL_TRANSACTIONS = [
  { label: "Open: buy on Jupiter and short on Phoenix", signature: "2mcGkoXrABhMEgTu6qCvJ8gdam49hXA3XqVHYCTsXsK6ekc7qU51fbGKtTjQeL6WhKCUgH2Ef29QY2ccayz3525U" },
  { label: "Close: buy the short back and sell", signature: "2kFuvtvaZxYpyQZ5bYRnLpcgtbTepKwcFiUaWXaFPw4Cb86QfE9Tp6KvCXd8BxFHc35M1AiSSdJeNUadqrxzga1R" },
] as const;

export default function MethodologyPage() {
  const formulas = workedExamples();
  return (
    <section aria-labelledby="method-title" className="mx-auto flex w-full max-w-[960px] flex-col gap-6">
      <div className="flex flex-col gap-1">
        <PageHeading id="method-title">Data &amp; methodology</PageHeading>
        <p className="text-muted-foreground">
          Where every number in FundFlow comes from, how it is worked out, and what it can&apos;t tell you.
        </p>
        <DataSources />
      </div>

      <section id="data-sources" aria-labelledby="method-data-sources" className={SECTION}>
        <h2 id="method-data-sources" className={H2}>
          Data sources
        </h2>
        <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-x-6 text-sm max-sm:grid-cols-1">
          {FIGURE_SOURCES.map((s) => (
            <div key={s.figure} className="col-span-full grid grid-cols-subgrid border-t py-2.5 first:border-t-0 max-sm:gap-0.5">
              <dt className="font-medium">{s.figure}</dt>
              <dd className="text-muted-foreground">{s.source}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="method-strategies" className={SECTION}>
        <h2 id="method-strategies" className={H2}>
          How the hedge works
        </h2>
        <p className={LEAD}>One position cancels the other&apos;s price moves, so what&apos;s left is the funding.</p>
        <div className="flex flex-col gap-1.5 rounded-md border px-4 py-3.5">
          <h3 className="font-semibold">Cash and carry: buy on Jupiter, short on Phoenix</h3>
          <p className="text-sm text-muted-foreground">
            Buy a coin&apos;s Solana token on Jupiter with USDC, deposit USDC on Phoenix as margin and short the same
            amount of the coin&apos;s perpetual there: a price-neutral hedge. If the price rises, the spot gains what the
            short loses, and the other way round. While shorts are paid, you collect funding every hour. The margin is the
            size ÷ leverage (1× to {formatInteger(MAX_HEDGE_LEVERAGE)}×, within Phoenix&apos;s live limit for the market), so at 1× a hedge ties up twice its
            size; hedges are ranked by return on capital: {formatInteger(EXAMPLE_HOLD_DAYS)} days of funding minus fees, over
            the spot plus the margin, as a yearly figure. The {formatInteger(EXAMPLE_HOLD_DAYS)}-day hold is only an example
            (&ldquo;hold {formatInteger(EXAMPLE_HOLD_DAYS)} days and you&apos;d earn this&rdquo;): it never hides a market or
            blocks one, and you can close any time. Scan&apos;s Cash &amp; carry tab lists every market whose Solana token checks
            out on Jupiter and whose funding APR (on the 7-day average) is at least the minimum you set, 5% by default, even
            when its fees take longer than {formatInteger(EXAMPLE_HOLD_DAYS)} days to pay back (its example return is then
            negative); break-even shows how long. A funding APR is earned on the short alone, so it is not the return on the
            capital the hedge ties up. Both legs open in one transaction with one signature. Before you sign, Earn reruns
            the CoinGecko checks on fresh data and checks the quote, price impact, wallet balances, collateral and
            leverage.
          </p>
        </div>
      </section>

      <section aria-labelledby="method-pages" className={SECTION}>
        <h2 id="method-pages" className={H2}>
          What each page shows
        </h2>
        <ul className="mt-2 flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">
          <li>
            <b className="font-semibold text-foreground">Overview.</b> What FundFlow does, its two strategies, one live
            featured Cash &amp; carry market (or a note that none qualifies right now) and how it works.
          </li>
          <li>
            <b className="font-semibold text-foreground">Scan, Cash &amp; carry.</b> Every Phoenix market whose spot token
            Jupiter can trade and whose funding APR meets your minimum (5% by default): funding APR, estimated net return on
            capital after fees over the 7-day example, break-even, risk and the CoinGecko checks, with a watchlist kept in
            this browser.
          </li>
          <li>
            <b className="font-semibold text-foreground">Scan, Perp to perp.</b> View-only funding routes: long one venue and
            short another on the same asset, every route touching at least one of {supportedNames}, with the funding spread,
            Gross APR per leg (at least 15% by default), a risk grade and how fresh each venue&apos;s data is. Trades open on
            the venues themselves.
          </li>
          <li>
            <b className="font-semibold text-foreground">Earn.</b> One Cash &amp; carry hedge: size, leverage, capital, fees
            and the 7-day example, then live checks, a transaction review and one signature.
          </li>
          <li>
            <b className="font-semibold text-foreground">Portfolio.</b> Active positions with funding earned, both legs&apos;
            price PnL, fees, unrealised net PnL, leverage, liquidation price and margin health; closed positions with their
            realised net PnL (spot result + short result + funding − every fee); a coin an earlier hedge left without its
            short (&ldquo;Not hedged&rdquo;, with Sell for USDC), idle
            margin on Phoenix, an hourly equity chart (missing hours are shown as gaps, not filled in), a history of opens,
            closes and funding payments, and shareable PnL cards built from those figures. Deposits and withdrawals never
            count as profit.
          </li>
        </ul>
      </section>

      <section aria-labelledby="method-markets" className={SECTION}>
        <h2 id="method-markets" className={H2}>
          Supported markets and token eligibility
        </h2>
        <p className={LEAD}>
          Cash &amp; carry lists a Phoenix market only when all of these hold:
        </p>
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

      <section aria-labelledby="method-scan" className={SECTION}>
        <h2 id="method-scan" className={H2}>
          Scan routes
        </h2>
        <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-sm">
          <li>
            <b className="font-semibold">Supported venues.</b> Every route has at least one leg on {supportedNames}; the
            other leg is one of those or any other tracked venue. Routes between two other venues (Binance and Bybit, say)
            are never built. A CEX ↔ CEX route always has Backpack as one leg.
          </li>
          <li>
            <b className="font-semibold">Legs.</b> One leg per venue and asset: the venue&apos;s deepest market by open
            interest. Legs match on CoinGecko ids, never on tickers. Contract multipliers come from the symbol (1000BONK,
            kPEPE and KBONK hold 1,000 coins, 1000000MOG a million), and CoinGecko&apos;s own 1,000-coin entries (1000BONK,
            1000SHIB) count as their coin only when the symbol shows that multiple. A market whose funding interval
            isn&apos;t verified is never a leg, and neither is a CoinGecko rate of exactly 0 (no reading).
          </li>
          <li>
            <b className="font-semibold">Direction and spread.</b> Each rate is divided by its market&apos;s own interval
            (1, 4 or 8 hours) into an hourly rate, then shown per 8 hours. Long goes on the lower rate and short on the
            higher one, so the spread (short − long) is never negative; equal rates give a spread of 0. A multiplier
            never changes a rate, since funding is a share of notional.
          </li>
          <li>
            <b className="font-semibold">Gross APR.</b> The 8-hour spread × 1,095: gross funding a year on one leg&apos;s
            notional. Both legs need margin, so at 1× the return on total capital is about half, and that is before
            trading fees, slippage, borrowing costs and collateral requirements.
          </li>
          <li>
            <b className="font-semibold">Hedgeable.</b> Both venues&apos; rates are ranked (verified interval, not rounded,
            data from CoinGecko or the venue), neither venue&apos;s data is stale, both markets have a trade page, and
            both legs have at least {formatCompactUsd(LIQUIDITY_MIN_OPEN_INTEREST_USD)} open interest and{" "}
            {formatCompactUsd(LIQUIDITY_MIN_VOLUME_24H_USD)} 24h volume. Scan needs no spot token or Jupiter quote.
          </li>
          <li>
            <b className="font-semibold">Grade.</b> The same checks and letters as Earn, applied to the route: the hourly
            spread over the hours both legs have stored (it must favour the route&apos;s direction in at least{" "}
            {formatPercent(STEADY_MIN_POSITIVE_SHARE, { decimals: 0 })} of them), the thinner leg&apos;s open interest and
            volume, the wider bid-ask spread, both legs&apos; taker fees to open and close against the daily spread on{" "}
            {formatUsd(ROUTE_SIZE_USD)} a leg, and US market hours. A price basis below the long worth more than{" "}
            {formatDecimalDays(MAX_BASIS_DAYS)} of the spread, funding that changed direction in the last day, and stale
            data each count as a failed check. Under {formatInteger(HISTORY_MIN_HOURS)} shared hours there is no grade.
          </li>
          <li>
            <b className="font-semibold">Basis.</b> The gap between the two legs&apos; prices per coin, multipliers
            removed. CoinGecko rounds prices to two decimals, so it is only worked out when both contracts trade at{" "}
            {formatUsd(BASIS_MIN_CONTRACT_PRICE_USD)} or more. Legs priced in different currencies (USDT, USDC, USD) still
            make a route, and the summary says so because the basis then includes their exchange rate. Two legs{" "}
            {formatPercent(CONTRACT_MISMATCH_BASIS, { decimals: 0 })} or more apart aren&apos;t the same contract and
            make no route.
          </li>
          <li>
            <b className="font-semibold">{formatInteger(EXAMPLE_HOLD_DAYS)}-day example.</b> Today&apos;s spread on{" "}
            {formatUsd(ROUTE_SIZE_USD)} a leg for {formatInteger(EXAMPLE_HOLD_DAYS)} days, minus both legs&apos; taker fees,
            shown only with verified fees and enough history. It&apos;s an example, not a forecast.
          </li>
          <li>
            <b className="font-semibold">Refresh.</b> The {solanaCount} Solana venues&apos; rates every 30 seconds (their
            own APIs, or CoinGecko when one doesn&apos;t answer), the other venues&apos; CoinGecko rates every 10 minutes,
            stored history every 5. Each venue shows when its rates were last read.
          </li>
        </ul>
      </section>

      <section aria-labelledby="method-venues" className={SECTION}>
        <h2 id="method-venues" className={H2}>
          Venues
        </h2>
        <p className={LEAD}>
          Each venue&apos;s funding interval and base taker fee (no volume or token discount), checked against the venue&apos;s own
          docs or API.
        </p>
        <ul className="mb-4 flex list-disc flex-col gap-1.5 pl-5 text-sm">
          <li>
            <b className="font-semibold">Market median.</b> The &ldquo;Will it last&rdquo; check compares Phoenix with every
            other venue&apos;s market on the same coin. Two markets count as the same coin only when CoinGecko gives them the
            same coin id, or the same RWA id for stocks; a ticker match alone is never enough.
          </li>
          <li>
            <b className="font-semibold">Data.</b> The {solanaCount} Solana venues use their own APIs for current funding
            (every 30 seconds) and 7-day hourly history (CoinGecko has no funding history). The CoinGecko API (Analyst plan,
            full precision for most venues) supplies the other {otherCount} venues&apos; funding, plus every venue&apos;s
            markets, open interest, volume, logos and prices, and the on-chain liquidity and peg data behind the hedge checks.
          </li>
          <li>
            <b className="font-semibold">Precision.</b> Lighter, Lighter (Robinhood Chain) and Extended round their own hourly
            funding rates to {formatPercent(FUNDING_ROUNDING_PERCENT / 100, { decimals: 4 })} (±
            {formatPercent((FUNDING_ROUNDING_PERCENT / 100 / 2) * 24 * 365, { decimals: 2 })} APR), so their markets are tagged Low
            precision (venue rounding) and left out of the market median; so are other venues&apos; hourly markets with rates
            on that grid.
          </li>
          <li>
            <b className="font-semibold">Not ranked.</b> A market whose funding interval or taker fee FundFlow can&apos;t verify is
            left out of the market median (Not ranked: interval unverified), never assumed.
          </li>
        </ul>
        <Suspense fallback={<VenueTable logos={{}} />}>
          <VenueTableWithLogos />
        </Suspense>
      </section>

      <section aria-labelledby="method-sources" className={SECTION}>
        <h2 id="method-sources" className={H2}>
          Every source in detail
        </h2>
        <p className={LEAD}>
          Market data is from the CoinGecko API, with fees and funding history from Jupiter and the venues. Your balances
          come from your wallet&apos;s public address.
        </p>
        <Suspense fallback={<p className="mb-4 text-sm text-muted-foreground">Checking snapshot health…</p>}>
          <SnapshotHealthLine />
        </Suspense>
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
                    <div className="text-xs text-muted-foreground">{s.endpoint}</div>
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

      <section aria-labelledby="method-math" className={SECTION}>
        <h2 id="method-math" className={H2}>
          How the numbers are worked out
        </h2>
        <p className={LEAD}>
          Each example uses round, hypothetical numbers: {formatUsd(SPOT_PERP_SIZE_USD)} per side and funding of{" "}
          {formatPercent(EXAMPLE.hourlyRate, { decimals: 4 })} an hour.
        </p>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] gap-3">
          {formulas.map((f) => (
            <div key={f.term} className="flex flex-col gap-1.5 rounded-md border px-4 py-3.5">
              <dt className="font-semibold">{f.term}</dt>
              <dd className="text-[13px] tabular-nums">{f.formula}</dd>
              <dd className="text-sm text-muted-foreground">{f.plain}</dd>
              <dd className="text-[13px]">
                <span className="text-muted-foreground">Example: </span>
                {f.example}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="method-grades" className={SECTION}>
        <h2 id="method-grades" className={H2}>
          Risk grades
        </h2>
        <p className={LEAD}>
          Every hedge gets four checks, and four more from CoinGecko. The grade counts the failures, and
          its tooltip says it in plain words, e.g. &ldquo;B: funding paid 6 of 7 days, exit liquidity $2.1M, peg gap
          0.3%&rdquo;. A failed check warns you before you sign; it never blocks a hedge.
        </p>
        <ul className="mb-4 flex list-disc flex-col gap-1.5 pl-5">
          {CHECKS.map((c) => (
            <li key={c.name}>
              <b className="font-semibold">{c.name}:</b> {c.text}
            </li>
          ))}
        </ul>
        <p className="mb-2 text-sm font-semibold">CoinGecko checks</p>
        <ul className="mb-4 flex list-disc flex-col gap-1.5 pl-5">
          {COINGECKO_CHECKS.map((c) => (
            <li key={c.name}>
              <b className="font-semibold">{c.name}:</b> {c.text}
            </li>
          ))}
        </ul>
        <ul className="mb-4 flex flex-col gap-1 text-sm">
          {GRADES.map((g) => (
            <li key={g.grade}>
              <b className="font-semibold">
                {g.grade} · {GRADE_LABEL[g.grade]}:
              </b>{" "}
              {g.rule}
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">
          <b className="font-semibold text-foreground">Building history.</b> A market needs at least{" "}
          {formatInteger(HISTORY_MIN_HOURS)} of the last {formatInteger(HISTORY_HOURS)} hourly rates before it gets a
          grade; nothing is filled in or estimated. The Solana venues publish their funding history, and FundFlow tops
          it up every hour.
        </p>
      </section>

      <section aria-labelledby="method-execution" className={SECTION}>
        <h2 id="method-execution" className={H2}>
          What you can do in FundFlow today
        </h2>
        <ul className="mt-2 flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">
          <li>
            <b className="font-semibold text-foreground">Find and compare hedges.</b> Earn and Scan update
            from live market data every few minutes.
          </li>
          {ONE_CLICK && (
            <li>
              <b className="font-semibold text-foreground">Earn on Phoenix in one transaction.</b> For a wallet Phoenix
              has activated, opening a hedge is one Solana v0 transaction and one wallet signature: a Jupiter swap from
              USDC to the coin, a USDC margin deposit on Phoenix (skipped when your idle Phoenix margin already covers it)
              and a Phoenix market short at 1× to {formatInteger(MAX_HEDGE_LEVERAGE)}×, capped by Phoenix&apos;s live
              leverage tiers. Both legs in one transaction. If any part fails, neither leg executes; a failed
              transaction can still cost its network fee. The short is the size you enter at Phoenix&apos;s mark,
              rounded down to whole lots, and must fill completely within{" "}
              {formatPercent(HEDGE_SLIPPAGE_BPS / 10_000, { decimals: 0 })} of the mark; the swap buys that notional of
              the coin within {formatPercent(HEDGE_SLIPPAGE_BPS / 10_000, { decimals: 0 })} of its quote, and FundFlow
              refuses a quote more than {formatPercent(MAX_HEDGE_MISMATCH, { decimals: 0 })} off the short. Before your
              wallet is asked, FundFlow checks your USDC and SOL, the funding, Phoenix&apos;s leverage limit and the exit
              liquidity, and that the transaction succeeds in a simulation and fits Solana&apos;s limits (
              {formatInteger(MAX_TRANSACTION_BYTES)} bytes, {formatInteger(MAX_TRANSACTION_ACCOUNTS)} accounts; FundFlow
              keeps it at {formatInteger(HEDGE_TARGET_BYTES)} bytes or less, using its Phoenix lookup table and
              Jupiter routes with fewer accounts, so your wallet&apos;s own checks pass). It sets an explicit
              compute-unit limit, compute-unit price and loaded-accounts-data limit. On Sign it rebuilds the
              transaction fresh and simulates it once more; if that fails, your wallet never opens. Your wallet only
              signs: FundFlow sends through its own RPC with preflight checks, never sends a signature twice, and
              doesn&apos;t send one that waited in your wallet longer than{" "}
              {formatInteger(WALLET_MAX_MS / 1000)} seconds. If a send&apos;s outcome is unclear, it checks the chain
              before any retry; a pool that fails is routed around on Try again.
            </li>
          )}
          {ONE_CLICK && (
            <li>
              <b className="font-semibold text-foreground">Track and close.</b> Portfolio pairs each Phoenix short with
              the spot it bought, read from the transactions that opened it, and shows the funding earned, fees, net PnL,
              net delta, leverage, liquidation price and margin health; equity is recorded every hour. Closing is one
              transaction too: buy the short back reduce-only, withdraw the hedge&apos;s margin and result, and sell the
              coin on Jupiter (never more than your wallet holds). FundFlow withdraws with Phoenix&apos;s plain
              withdrawal instruction, so it doesn&apos;t pay the 0.50 USDC fee Phoenix&apos;s own app charges for
              immediate withdrawals; idle margin on Phoenix can be withdrawn the same way from Portfolio. A coin an
              earlier two-signature hedge left without its short shows as Not hedged, with one Sell for USDC
              transaction.
            </li>
          )}
          {ONE_CLICK && (
            <li>
              <b className="font-semibold text-foreground">Verification status.</b> Atomic opening and closing is tested
              on recorded API responses and simulation; a live mainnet open and close from a wallet is still pending
              manual verification.
            </li>
          )}
          <li>
            <b className="font-semibold text-foreground">Open the trade on the venue.</b> Trade ↗ opens the market on the
            venue in a new tab, where you place the order with your own account or wallet (Orderly has no trading page of its
            own; its link opens Orderly&apos;s market dashboard).
            {ONE_CLICK ? null : " On Earn you buy the spot leg on Jupiter yourself."}
          </li>
          <li>
            <b className="font-semibold text-foreground">See your balances.</b> Connecting a wallet shows its SOL and USDC
            balances; FundFlow only reads your public address.
          </li>
        </ul>
      </section>

      <section id="real-transactions" aria-labelledby="method-real-transactions" className={SECTION}>
        <h2 id="method-real-transactions" className={H2}>
          Real transactions
        </h2>
        <p className={LEAD}>
          Two mainnet transactions FundFlow sent from a real wallet, on Solscan. They were made with an earlier version of
          FundFlow, before the current atomic open and close.
        </p>
        <ul className="mt-2 flex flex-col gap-1 text-sm">
          {REAL_TRANSACTIONS.map((t) => (
            <li key={t.signature}>
              <a
                href={solscanTransactionUrl(t.signature)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 hover:text-muted-foreground sm:min-h-8"
              >
                {t.label} on Solscan<span className="sr-only"> (opens in a new tab)</span>
                <span aria-hidden="true">&nbsp;↗</span>
              </a>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="method-roadmap" className={SECTION}>
        <h2 id="method-roadmap" className={H2}>
          Roadmap (not live)
        </h2>
        <p className={LEAD}>Planned, not part of FundFlow today.</p>
        <ul className="mt-2 flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">
          <li>Atomic position rebalancing.</li>
          <li>Leverage adjustments up to 5× where the venue supports it.</li>
          <li>Telegram alerts, funding reversal alerts and liquidation warnings.</li>
          <li>Automated position management.</li>
        </ul>
      </section>

      <div className={`${SECTION} grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] gap-6`}>
        <section aria-labelledby="method-limits">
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
              <b className="font-semibold text-foreground">Venue risk.</b> Each venue can pause, change fees or go down.
            </li>
          </ul>
        </section>
        <section aria-labelledby="method-safety">
          <h2 id="method-safety" className={H2}>
            Your safety
          </h2>
          <ul className="mt-2 flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">
            <li>
              <b className="font-semibold text-foreground">You approve every trade</b> in your own wallet.
            </li>
            <li>
              <b className="font-semibold text-foreground">FundFlow can never move your money.</b> Every deposit, trade
              and withdrawal is a transaction you sign in your wallet.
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
