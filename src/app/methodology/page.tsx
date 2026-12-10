import type { Metadata } from "next";
import { Suspense } from "react";

import { SnapshotHealthLine } from "@/components/methodology/snapshot-health";
import { VenueTable, VenueTableWithLogos } from "@/components/methodology/venue-table";
import { PageHeading } from "@/components/page-heading";
import {
  BREAK_EVEN_MAX_DAYS,
  GRADE_LABEL,
  LIQUIDITY_MAX_SPREAD_PERCENT,
  LIQUIDITY_MIN_OPEN_INTEREST_USD,
  LIQUIDITY_MIN_VOLUME_24H_USD,
  PAIR_A_MIN_HOURS,
  PAIR_MIN_GRADE_HOURS,
  STEADY_HISTORY_HOURS,
  STEADY_MAX_APR_STDDEV,
  STEADY_MIN_POSITIVE_SHARE,
} from "@/lib/grades";
import { BENCHMARK_MIN_VENUES } from "@/lib/benchmark";
import { EFFICIENT_HEDGE_ENABLED } from "@/lib/efficient-hedge-config";
import {
  LASTING_BAND,
  MAX_BASIS_DAYS,
  MAX_EXIT_LIQUIDITY_SHARE,
  MAX_PEG_GAP,
  MIN_EXIT_LIQUIDITY_USD,
  PHOENIX_ONLY_RATIO,
} from "@/lib/hedge-checks";
import { HISTORY_HOURS, HISTORY_MIN_HOURS } from "@/lib/history";
import { HEDGE_SLIPPAGE_BPS, MAX_TRANSACTION_ACCOUNTS, MAX_TRANSACTION_BYTES } from "@/lib/hedge-tx";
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
  fundingOverDaysUsd,
  hourlyRateFromPercent,
  netApr,
  efficientCapitalUsd,
  haircutTopUpUsd,
  lstShortBaseUnits,
  pegGap,
  returnOnCapital,
  stakingYield,
  standardCapitalUsd,
  pairFeesBps,
  priceDifference,
  spreadApr,
  spreadPerDayUsd,
} from "@/lib/math";
import { CHECK_SPREAD_APR_ABOVE, SPOT_PRICE_MAX_DEVIATION } from "@/lib/scanner-model";
import { SPOT_QUOTE_MAX_AGE_SECONDS } from "@/lib/spot-quotes";
import { FUNDING_ROUNDING_PERCENT } from "@/lib/pair-data";
import { HOLD_DAYS, PERP_PERP_SIZE_USD, SOLANA_VENUES, SPOT_PERP_SIZE_USD, VENUES } from "@/lib/venues";

export const metadata: Metadata = { title: "Data & methodology" };

const CARD = "rounded-[14px] border bg-card p-6 shadow-sm max-sm:p-5";
const H2 = "mb-1 text-lg font-semibold";
const LEAD = "mb-4 text-sm text-muted-foreground";

// Worked examples: round, hypothetical inputs (not market data), run through the same math as the app.
const EXAMPLE = {
  hourlyRate: 0.00006,
  feesBps: 43,
  shortApr: 0.438,
  longApr: 0.092,
  shortPrice: 100.1,
  longPrice: 100,
};

function workedExamples() {
  const { hourlyRate, feesBps, shortApr, longApr, shortPrice, longPrice } = EXAMPLE;
  const amount = SPOT_PERP_SIZE_USD;
  const daily = dailyFundingUsd(amount, hourlyRate);
  const fees = bpsOfUsd(amount, feesBps);
  const days = breakEvenDays(fees, daily) ?? 0;
  const week = fundingOverDaysUsd(amount, hourlyRate, HOLD_DAYS);
  const spread = spreadApr(shortApr, longApr);
  const rate = formatPercent(hourlyRate, { decimals: 4 });
  const hold = formatInteger(HOLD_DAYS);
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
        "Everything a hedge on Hedges costs to get in and out, in basis points: Phoenix's taker fee to open and close, its bid-ask spread, and what buying and selling the coin on Jupiter loses.",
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
    {
      term: "Return on capital",
      formula: `(${hold} days of funding + staking − fees) ÷ capital × 365 ÷ ${hold}`,
      plain:
        "Net APR divides by the hedge size; this divides by everything the hedge ties up: the spot plus the same in USDC margin for a standard hedge, the spot plus the haircut top-up for an efficient one, and the size on each leg for Advanced.",
      example: `(${formatUsd(week)} − ${formatUsd(fees)}) ÷ ${formatUsd(standardCapitalUsd(amount))} × 365 ÷ ${hold} ≈ ${formatPercent(
        returnOnCapital({ fundingUsd: week, stakingUsd: 0, feesUsd: fees, capitalUsd: standardCapitalUsd(amount), holdDays: HOLD_DAYS }) ?? 0
      )} (standard)`,
    },
    {
      term: "Efficient hedge",
      formula: "top-up = spot × haircut · short = LST × stake-pool rate, to the nearest lot",
      plain:
        "The margin token covers the short at Phoenix's haircut and USDC covers the rest. The short matches the SOL the LST is worth, so the hedge stays neutral as staking accrues.",
      example: `${formatUsd(amount)} of JitoSOL at a 20% haircut: ${formatUsd(haircutTopUpUsd(amount, 2_000))} top-up, ${formatUsd(
        efficientCapitalUsd(amount, 2_000)
      )} of capital; 12.7218 JitoSOL × 1.315969 = ${lstShortBaseUnits(12.7218, 1.315969, 2)} SOL short`,
    },
    {
      term: "Staking yield and peg",
      formula: "(LST/SOL now ÷ 30 days ago − 1) × 365 ÷ 30 · peg gap = LST ÷ (SOL × rate) − 1",
      plain: "Both from CoinGecko prices: what the LST's price ratio to SOL grew by over 30 days, and how far its market price sits from what the stake pool says it's worth.",
      example: `1.3100 → 1.3159 ≈ ${formatPercent(stakingYield(1.3159, 1.31, 30) ?? 0)} a year; $78.63 ÷ ($59.81 × 1.315969) − 1 ≈ ${formatPercent(
        pegGap(78.63, 59.81, 1.315969),
        { signed: true, decimals: 2 }
      )}`,
    },
    {
      term: "Spread (Advanced)",
      formula: "short venue rate − long venue rate",
      plain: "The gap between what two venues pay for the same coin.",
      example: `${formatPercent(shortApr)} − ${formatPercent(longApr)} = ${formatPercent(spread)} a year`,
    },
    {
      term: "Net APR (Advanced)",
      formula: `(${hold} days of spread − both legs' taker fees to open and close) ÷ size × 365 ÷ ${hold}`,
      plain: `What a pair keeps over a ${hold}-day hold on the size per side, after each venue's taker fee on the way in and out.`,
      example: `fees 2 × (3.5 + 5) = ${formatInteger(pairFeesBps(3.5, 5))} bps of ${formatUsd(PERP_PERP_SIZE_USD)} = ${formatUsd(
        bpsOfUsd(PERP_PERP_SIZE_USD, pairFeesBps(3.5, 5))
      )}; (${formatUsd(spreadPerDayUsd(PERP_PERP_SIZE_USD, spread) * HOLD_DAYS)} − ${formatUsd(bpsOfUsd(PERP_PERP_SIZE_USD, pairFeesBps(3.5, 5)))}) ÷ ${formatUsd(
        PERP_PERP_SIZE_USD
      )} × 365 ÷ ${hold} ≈ ${formatPercent(
        netApr({
          amountUsd: PERP_PERP_SIZE_USD,
          hourlyRate: spread / (24 * 365),
          feesUsd: bpsOfUsd(PERP_PERP_SIZE_USD, pairFeesBps(3.5, 5)),
          holdDays: HOLD_DAYS,
        })
      )}`,
    },
    {
      term: "Spread per day",
      formula: "size × spread APR ÷ 365",
      plain: "What the spread pays each day on each side.",
      example: `${formatUsd(PERP_PERP_SIZE_USD)} × ${formatPercent(spread)} ÷ 365 ≈ ${formatUsd(
        spreadPerDayUsd(PERP_PERP_SIZE_USD, spread)
      )}`,
    },
    {
      term: "Price difference",
      formula: "(short venue price − long venue price) ÷ long venue price",
      plain: "How far apart the two perps trade. It closes by the time you exit, for better or worse.",
      example: `(${formatUsd(shortPrice)} − ${formatUsd(longPrice)}) ÷ ${formatUsd(longPrice)} = ${formatPercent(
        priceDifference(shortPrice, longPrice),
        { signed: true, decimals: 2 }
      )}`,
    },
  ];
}

const venueCount = formatInteger(VENUES.length);
const solanaVenueNames = SOLANA_VENUES.map((v) => v.name).join(", ").replace(/, ([^,]+)$/, " and $1");
/** One-click hedges are on once FundFlow's Phoenix lookup table is configured. */
const ONE_CLICK = Boolean(process.env.NEXT_PUBLIC_PHOENIX_LUT);
const SOURCES = [
  {
    name: "CoinGecko API",
    endpoint: "/derivatives",
    use: `Funding rates of the 30 non-Solana venues (Analyst plan, full precision for most venues), and prices, open interest, 24h volume and spread for every perp on all ${venueCount}`,
    refresh: "Every 2 minutes (Solana venues), 10 minutes (others)",
  },
  {
    name: "Solana venues' APIs",
    endpoint: "Phoenix · BULK · Backpack",
    use: "The current funding rate of every market on the three Solana venues (CoinGecko supplies the other 30 venues' rates)",
    refresh: "Every 2 minutes",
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
    name: "Venue APIs",
    endpoint: "Phoenix · BULK · Backpack",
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
    name: "Phoenix API",
    endpoint: "/v1/collateral/assets",
    use: "Margin-token hedges: each margin token's haircut, per-trader and global caps, oracle and whether it's active",
    refresh: "Every 2 minutes, and live when you open a hedge",
  },
  {
    name: "Solana RPC",
    endpoint: "Jito and Helius (hSOL) stake pool accounts",
    use: "JitoSOL's and hSOL's exchange rates to SOL: a staked hedge's short size and the peg it's checked against",
    refresh: "Every 2 minutes, and live when you open a hedge",
  },
  {
    name: "CoinGecko API",
    endpoint: "/coins/{id}/market_chart",
    use: "30 days of each staked token's and SOL's prices: its staking yield",
    refresh: "Every 10 minutes",
  },
  {
    name: "CoinGecko API",
    endpoint: "/onchain/wallets/{address}/balances",
    use: "The tokens in your connected wallet, for Hedge what you hold (FundFlow only reads your public address)",
    refresh: "Every 2 minutes while connected",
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
    use: "24-hour funding changes and the Funding flipped flag; for every other venue's market that can pair with a Solana venue, the hourly rates Advanced grades come from",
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

/** hedges on Hedges get four more checks from CoinGecko, cached 10 minutes (src/lib/hedge-checks.ts). */
const COINGECKO_CHECKS = [
  {
    name: "Will it last",
    text: `Phoenix's funding against the market median for the same coin: the ranked non-Solana venues' rates, each turned into an hourly rate with its own market's interval, one market per venue, at least ${formatInteger(BENCHMARK_MIN_VENUES)} venues. Within ±${formatPercent(LASTING_BAND, { decimals: 0 })} of the median reads "Market-wide · likely to last"; above ${formatInteger(PHOENIX_ONLY_RATIO)}× reads "Phoenix only · may fade fast" and fails the check.`,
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
  { grade: "A", rule: "passes every check", className: "bg-grade-a-bg text-grade-a" },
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

      <section aria-labelledby="method-strategies" className={CARD}>
        <h2 id="method-strategies" className={H2}>
          Two ways to earn funding
        </h2>
        <p className={LEAD}>Both are hedges: one position cancels the other&apos;s price moves, so what&apos;s left is the funding.</p>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] gap-3">
          <div className="flex flex-col gap-1.5 rounded-[10px] border px-4 py-3.5">
            <h3 className="font-semibold">Hedges: Phoenix and Jupiter</h3>
            <p className="text-sm text-muted-foreground">
              Buy a coin&apos;s Solana token on Jupiter and short the same amount as a perpetual on Phoenix. While
              shorts are paid, you collect funding every hour. Hedges are ranked by net APR after fees for a{" "}
              {formatInteger(HOLD_DAYS)} day hold, with return on capital next to it.
            </p>
            <p className="text-sm text-muted-foreground">
              <b className="font-semibold text-foreground">Standard hedge</b> (any coin): USDC is the margin for the short,
              so it ties up about twice the hedge size. <b className="font-semibold text-foreground">Efficient hedge</b>{" "}
              (SOL, with JitoSOL first): the JitoSOL you buy goes straight to Phoenix as the margin, plus a USDC top-up
              for Phoenix&apos;s haircut on it, so it ties up the spot plus the top-up and earns staking. Its haircut, caps,
              oracle and whether it&apos;s active are read live from Phoenix&apos;s collateral registry; the short is the
              JitoSOL × its stake pool&apos;s exchange rate, to the nearest lot. If JitoSOL&apos;s price feed on Phoenix goes
              stale, Phoenix counts it as 0 margin until pricing resumes, so only the top-up backs the short; the preview
              shows that liquidation price.
              {!EFFICIENT_HEDGE_ENABLED && " Efficient hedges are still being tested and aren't switched on yet."}
            </p>
          </div>
          <div className="flex flex-col gap-1.5 rounded-[10px] border px-4 py-3.5">
            <h3 className="font-semibold">Advanced: {venueCount} venues, one leg on Solana</h3>
            <p className="text-sm text-muted-foreground">
              Short a coin where funding pays the most and long it where it pays the least, on two different venues, one of
              them a Solana venue ({solanaVenueNames}). Each coin gets one pair: the highest net APR after both
              venues&apos; taker fees between markets with at least {formatCompactUsd(LIQUIDITY_MIN_OPEN_INTEREST_USD)} open
              interest and {formatCompactUsd(LIQUIDITY_MIN_VOLUME_24H_USD)} of 24h volume, or else its best pair, flagged
              Thin book. Pick the venues to pair with the Venues filter.
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="method-markets" className={CARD}>
        <h2 id="method-markets" className={H2}>
          Supported markets and token eligibility
        </h2>
        <p className={LEAD}>
          Advanced covers every perpetual CoinGecko reports on the {venueCount} venues below, crypto and TradFi, for coins a
          Solana venue also lists (a pair always has a Solana leg). Two markets pair only when CoinGecko gives them the same
          coin id, or the same RWA id for stocks; a ticker match alone is never enough. Hedges shows a Phoenix market
          only when all of these hold:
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

      <section aria-labelledby="method-venues" className={CARD}>
        <h2 id="method-venues" className={H2}>
          Venues
        </h2>
        <p className={LEAD}>
          Each venue&apos;s funding interval and base taker fee (no volume or token discount), checked against the venue&apos;s own
          docs or API.
        </p>
        <ul className="mb-4 flex list-disc flex-col gap-1.5 pl-5 text-sm">
          <li>
            <b className="font-semibold">Pair rule.</b> Every pair has at least one leg on a Solana venue; the other leg can be
            on any venue, another Solana venue included. Pairs without a Solana leg are never shown, and two markets pair
            only when CoinGecko gives them the same coin id, or the same RWA id for stocks.
          </li>
          <li>
            <b className="font-semibold">Ranking.</b> Each coin shows its best pair among the venues you tick. Pairs between deep
            books with precise rates come first, then by net APR after both venues&apos; taker fees; thin books next; low-precision
            pairs last. A spread over {formatPercent(CHECK_SPREAD_APR_ABOVE, { decimals: 0 })} APR shows &ldquo;Check before
            trading&rdquo;: more often a data or contract mismatch than a trade.
          </li>
          <li>
            <b className="font-semibold">Data.</b> The three Solana venues use their own APIs for 7-day hourly history (CoinGecko
            has no funding history) and a 2-minute refresh. The CoinGecko API (Analyst plan, full precision for most venues)
            supplies the other 30 venues&apos; funding, plus every venue&apos;s markets, open interest, volume, logos and
            prices, and the on-chain liquidity and peg data behind the hedge checks.
          </li>
          <li>
            <b className="font-semibold">Precision.</b> Lighter, Lighter (Robinhood Chain) and Extended round their own hourly
            funding rates to {formatPercent(FUNDING_ROUNDING_PERCENT / 100, { decimals: 4 })} (±
            {formatPercent((FUNDING_ROUNDING_PERCENT / 100 / 2) * 24 * 365, { decimals: 2 })} APR), so their markets are tagged Low
            precision (venue rounding) and never ranked at the top; so are other venues&apos; hourly markets with rates on that
            grid.
          </li>
          <li>
            <b className="font-semibold">Not ranked.</b> A market whose funding interval or taker fee FundFlow can&apos;t verify is
            left out of pairs (Not ranked: interval unverified), never assumed.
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
        <p className={LEAD}>
          Every hedge gets four checks; hedges on Hedges get four more from CoinGecko. The grade counts the failures, and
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
        <p className="mb-2 text-sm font-semibold">Hedges, via CoinGecko</p>
        <ul className="mb-4 flex list-disc flex-col gap-1.5 pl-5">
          {COINGECKO_CHECKS.map((c) => (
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
          grade; nothing is filled in or estimated. The Solana venues publish their funding history, and FundFlow tops
          it up every hour.
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          <b className="font-semibold text-foreground">Advanced pairs.</b> The steady-funding check looks at the spread, hour
          by hour where both legs have a rate: Solana legs from the venue&apos;s own history, other legs from FundFlow&apos;s hourly
          snapshots. Liquidity is checked on both legs. A pair gets a grade after {formatInteger(PAIR_MIN_GRADE_HOURS)} hours of
          history, shows &ldquo;Grade from N of M hours recorded&rdquo; (M counts the hours since the first one, so missing
          snapshots show as the difference, never filled in) until it has all {formatInteger(STEADY_HISTORY_HOURS)}, and never
          gets an A on under {formatInteger(PAIR_A_MIN_HOURS)} recorded hours. Biggest moves compares each Solana market with the
          venue&apos;s own rate 24 hours ago; a market without one is compared with a snapshot 20–28 hours old and labelled
          with its age (&ldquo;vs 21h ago&rdquo;), or left out.
        </p>
      </section>

      <section aria-labelledby="method-execution" className={CARD}>
        <h2 id="method-execution" className={H2}>
          What you can do in FundFlow today
        </h2>
        <ul className="mt-2 flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">
          <li>
            <b className="font-semibold text-foreground">Find and compare hedges.</b> Both scanners and Earn update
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
              checks as opening. An efficient hedge&apos;s close also withdraws the JitoSOL from Phoenix before selling it,
              and Portfolio shows its staking earned apart from funding. FundFlow withdraws with Phoenix&apos;s plain
              withdrawal instructions, so neither close pays the 0.50 USDC fee Phoenix&apos;s own app charges for immediate
              withdrawals.
            </li>
          )}
          <li>
            <b className="font-semibold text-foreground">Open the trade on the venue.</b> Trade ↗ opens the market on the
            venue in a new tab, where you place the order with your own account or wallet (Orderly has no trading page of its
            own; its link opens Orderly&apos;s market dashboard).
            {ONE_CLICK ? " Advanced is always two trades you place yourself." : " On Hedges you buy the spot leg on Jupiter yourself."}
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
              <b className="font-semibold text-foreground">Venue risk.</b> Each venue can pause, change fees or go down.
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
