import { describe, expect, it } from "vitest";
import {
  hedgedCapitalUsd,
  hedgeReturn,
  returnOnCapitalSoFar,
  returnOnCapital,
  standardCapitalUsd,
  basisFundingDays,
  fundingRatio,
  shareOf,
  baseUnitsForUsd,
  computeUnitLimitFor,
  formatUnits,
  annualisedReturn,
  buyPriceLimitUsd,
  chartSegments,
  hoursRecorded,
  closeWithdrawUsd,
  formatDateTime,
  loadedAccountsDataLimitFor,
  MAX_LOADED_ACCOUNTS_DATA_BYTES,
  formatMinutes,
  formatUsdFine,
  hedgeUsdcUnits,
  liquidationDistance,
  lotSize,
  remainingBreakEvenDays,
  secondsToNextHour,
  unhedgedUnits,
  networkFeeLamports,
  sellPriceLimitUsd,
  shortfallUnits,
  usdToUnits,
  bpsOfUsd,
  isQuantised,
  breakEvenDays,
  dailyFundingUsd,
  formatAge,
  formatBps,
  formatCompactUsd,
  formatDays,
  formatDecimalDays,
  formatInteger,
  formatPercent,
  formatTokenAmount,
  formatTokenAmountShort,
  lamportsToSol,
  sumTokenUnits,
  tokenPriceUsd,
  valueUsd,
  formatUsd,
  fundingAprFromHourlyRate,
  fundingFlipped,
  fundingOverDaysUsd,
  hourlyRateFromPercent,
  mean,
  median,
  paidDays,
  positiveShare,
  standardDeviation,
  netApr,
  netExposureUsd,
  priceDifference,
  spotPerpFeesBps,
  roundTripCostUsd,
  secondsSince,
  shareOfMax,
  spotPerpFeesUsd,
  usdAsBps,
} from "./math";

// The worked examples on the design's methodology page: JUP hedge on Phoenix,
// $1,000 per side, funding 0.0060% an hour.
const HOURLY = 0.00006;

describe("capital and return", () => {
  it("ties up the spot plus the same amount of USDC margin", () => {
    expect(standardCapitalUsd(1_000)).toBe(2_000);
  });

  it("returns funding after fees on everything the hedge ties up", () => {
    // $1,000 hedge, 7 days: $10.08 funding, $4.30 fees, $2,000 of capital.
    expect(returnOnCapital({ fundingUsd: 10.08, feesUsd: 4.3, capitalUsd: 2_000, holdDays: 7 })).toBeCloseTo(((10.08 - 4.3) / 2_000) * (365 / 7), 12);
    expect(returnOnCapital({ fundingUsd: 1, feesUsd: 0, capitalUsd: 0, holdDays: 7 })).toBeNull();
  });

  it("hedgeReturn: net APR on the size, return on capital on twice the size", () => {
    const amountUsd = 1_000;
    const hourlyRate = 0.108 / 8_760;
    const feesUsd = bpsOfUsd(amountUsd, 20);
    const r = hedgeReturn({ amountUsd, hourlyRate, feesUsd, capitalUsd: standardCapitalUsd(amountUsd), holdDays: 7 });
    expect(r.fundingUsd).toBeCloseTo(fundingOverDaysUsd(amountUsd, hourlyRate, 7), 12);
    expect(r.netApr).toBeCloseTo(netApr({ amountUsd, hourlyRate, feesUsd, holdDays: 7 }), 12);
    expect(r.returnOnCapital).toBeCloseTo(r.netApr / 2, 12);
  });
});

describe("CoinGecko checks", () => {
  it("takes the middle value, or the mean of the two middle ones", () => {
    expect(median([0.3, -0.1, 0.2])).toBe(0.2);
    expect(median([0.4, 0.1, 0.3, 0.2])).toBeCloseTo(0.25, 12);
    expect(median([])).toBeNull();
  });

  it("compares Phoenix with the market median as a multiple, only when the median pays shorts", () => {
    expect(fundingRatio(0.3, 0.1)).toBeCloseTo(3, 12);
    expect(fundingRatio(0.3, 0)).toBeNull();
    expect(fundingRatio(0.3, -0.05)).toBeNull();
  });

  it("prices an entry basis in days of funding", () => {
    // 0.5% basis, 0.001% an hour = 0.024% a day → 20.8 days.
    expect(basisFundingDays(-0.005, 0.00001)).toBeCloseTo(0.005 / 0.00024, 9);
    expect(basisFundingDays(0.005, 0.00001)).toBeCloseTo(0.005 / 0.00024, 9);
    expect(basisFundingDays(0.005, 0)).toBeNull();
  });

  it("takes a share of a whole, only when there is one", () => {
    expect(shareOf(1_000, 200_000)).toBeCloseTo(0.005, 12);
    expect(shareOf(1_000, 0)).toBeNull();
  });

  it("counts the days funding paid shorts", () => {
    const day = (rate: number) => Array.from({ length: 24 }, () => rate);
    // Six paying days and one where shorts paid; the last day is missing 5 hours but still counts.
    const week = [...day(0.00001), ...day(0.00001), ...day(-0.00002), ...day(0.00001), ...day(0.00001), ...day(0.00001), ...day(0.00001).slice(5)];
    expect(paidDays(week)).toEqual({ paid: 6, days: 7 });
    // A day whose losing hours outweigh its paying ones didn't pay.
    expect(paidDays([...Array.from({ length: 23 }, () => 0.00001), -0.001])).toEqual({ paid: 0, days: 1 });
  });
});

describe("rates", () => {
  it("converts CoinGecko percent-per-interval funding to a fraction per hour", () => {
    expect(hourlyRateFromPercent(0.006, 1)).toBeCloseTo(HOURLY, 15);
    expect(hourlyRateFromPercent(0.01, 8)).toBeCloseTo(0.0000125, 15);
  });

  it("annualises an hourly rate over 24 × 365 hours (design: ≈ 52.6% a year)", () => {
    expect(fundingAprFromHourlyRate(HOURLY)).toBeCloseTo(0.5256, 12);
    expect(fundingAprFromHourlyRate(-0.00005)).toBeCloseTo(-0.438, 12);
    expect(fundingAprFromHourlyRate(0)).toBe(0);
  });

  it("detects a funding flip only when the sign changes", () => {
    expect(fundingFlipped(-0.05, 0.1)).toBe(true);
    expect(fundingFlipped(0.05, -0.1)).toBe(true);
    expect(fundingFlipped(0.05, 0.1)).toBe(false);
    expect(fundingFlipped(0, 0.1)).toBe(false);
  });

  it("averages values and returns null for none", () => {
    expect(mean([0.1, 0.2, 0.6])).toBeCloseTo(0.3, 12);
    expect(mean([])).toBeNull();
  });

  it("measures the share of strictly positive values; zero is not positive", () => {
    expect(positiveShare([0.1, -0.2, 0, 0.3])).toBe(0.5);
    expect(positiveShare([0, 0, 0])).toBe(0);
    expect(positiveShare([])).toBeNull();
  });

  it("computes the population standard deviation", () => {
    // Mean 5, squared deviations 9,1,1,1,0,0,4,16 → variance 4.
    expect(standardDeviation([2, 4, 4, 4, 5, 5, 7, 9])).toBe(2);
    expect(standardDeviation([3, 3, 3])).toBe(0);
    expect(standardDeviation([])).toBeNull();
  });
});

describe("money", () => {
  it("computes funding per day (design: $1,000 × 0.0060% × 24 ≈ $1.44)", () => {
    expect(dailyFundingUsd(1000, HOURLY)).toBeCloseTo(1.44, 12);
    expect(fundingOverDaysUsd(1000, HOURLY, 7)).toBeCloseTo(10.08, 12);
  });

  it("converts between basis points and dollars (design: 43 bps on $1,000 = $4.30)", () => {
    expect(bpsOfUsd(1000, 43)).toBeCloseTo(4.3, 12);
    expect(usdAsBps(4.3, 1000)).toBeCloseTo(43, 12);
  });

  it("prices the spot round trip as money in minus money out", () => {
    expect(roundTripCostUsd(1000, 998.154613)).toBeCloseTo(1.845387, 9);
  });

  it("adds perp fees both ways, the perp spread and the spot round trip", () => {
    const fees = spotPerpFeesUsd({
      amountUsd: 1000,
      perpTakerFeeBps: 3.5,
      perpSpreadPercent: 0.05,
      spotRoundTripUsd: 1.85,
    });
    // 7 bps of perp fees ($0.70) + 0.05% spread ($0.50) + $1.85 spot.
    expect(fees).toBeCloseTo(3.05, 12);
  });

  it("computes break-even days (design: $4.30 ÷ $1.44 ≈ 3.0 days)", () => {
    expect(breakEvenDays(4.3, 1.44)).toBeCloseTo(2.986, 3);
  });

  it("has no break-even when funding earns nothing or costs money", () => {
    expect(breakEvenDays(4.3, 0)).toBeNull();
    expect(breakEvenDays(4.3, -1)).toBeNull();
  });

  it("computes net APR over a 7-day hold (design: ≈ 30.1%)", () => {
    const apr = netApr({ amountUsd: 1000, hourlyRate: HOURLY, feesUsd: 4.3, holdDays: 7 });
    expect(apr).toBeCloseTo(((10.08 - 4.3) / 1000) * (365 / 7), 12);
    expect(apr).toBeCloseTo(0.3014, 4);
  });

  it("goes negative when fees exceed a week of funding", () => {
    expect(netApr({ amountUsd: 1000, hourlyRate: 0.000001, feesUsd: 5, holdDays: 7 })).toBeLessThan(0);
  });

  it("nets equal legs to zero exposure", () => {
    expect(netExposureUsd(1000, 1000)).toBe(0);
  });

  it("scales bar widths against the largest value", () => {
    expect(shareOfMax(0.381, 0.526)).toBeCloseTo(0.7243, 4);
    expect(shareOfMax(0.6, 0.5)).toBe(1);
    expect(shareOfMax(-0.1, 0.5)).toBe(0);
    expect(shareOfMax(0.1, 0)).toBe(0);
  });

  it("measures the price gap between two legs relative to the long leg", () => {
    expect(priceDifference(60.06, 60)).toBeCloseTo(0.001, 12);
    expect(priceDifference(59.94, 60)).toBeCloseTo(-0.001, 12);
  });

  it("adds hedge costs in basis points: perp taker both ways, perp spread, spot round trip", () => {
    // 3.5 × 2 = 7 bps + 0.05% spread = 5 bps + 18.5 bps spot = 30.5 bps.
    expect(spotPerpFeesBps({ perpTakerFeeBps: 3.5, perpSpreadPercent: 0.05, spotCostBps: 18.5 })).toBeCloseTo(30.5, 12);
    // Same as the dollar formula on $1,000 (design: 43 bps on $1,000 = $4.30).
    expect(
      spotPerpFeesUsd({ amountUsd: 1000, perpTakerFeeBps: 3.5, perpSpreadPercent: 0.05, spotRoundTripUsd: 1.85 })
    ).toBeCloseTo(bpsOfUsd(1000, spotPerpFeesBps({ perpTakerFeeBps: 3.5, perpSpreadPercent: 0.05, spotCostBps: 18.5 })), 12);
  });

  it("counts whole seconds since a timestamp and never goes negative", () => {
    expect(secondsSince(1_000, 13_999)).toBe(12);
    expect(secondsSince(5_000, 1_000)).toBe(0);
  });
});

describe("formatting", () => {
  it("formats percentages with one decimal and an optional sign", () => {
    expect(formatPercent(0.5256)).toBe("52.6%");
    expect(formatPercent(0.3014, { signed: true })).toBe("+30.1%");
    expect(formatPercent(-0.042, { signed: true })).toBe("−4.2%");
    expect(formatPercent(-0.042)).toBe("−4.2%");
    expect(formatPercent(0.00004, { signed: true })).toBe("0.0%");
    expect(formatPercent(-0.00004)).toBe("0.0%");
  });

  it("formats dollars with cents only when there are cents", () => {
    expect(formatUsd(1.44)).toBe("$1.44");
    expect(formatUsd(1000)).toBe("$1,000");
    expect(formatUsd(10_000)).toBe("$10,000");
    expect(formatUsd(9.4795)).toBe("$9.48");
    expect(formatUsd(0.5)).toBe("$0.50");
    expect(formatUsd(5.78, { signed: true })).toBe("+$5.78");
    expect(formatUsd(-2.15)).toBe("−$2.15");
    expect(formatUsd(0)).toBe("$0");
    expect(formatUsd(0.001, { signed: true })).toBe("+$0.00");
  });

  it("formats integers, days and ages", () => {
    expect(formatInteger(14)).toBe("14");
    expect(formatInteger(1234.4)).toBe("1,234");
    expect(formatDays(2.986)).toBe("3 days");
    expect(formatDays(1.2)).toBe("1 day");
    expect(formatDays(0.4)).toBe("under a day");
    expect(formatAge(12)).toBe("12s");
    expect(formatAge(185)).toBe("3m");
    expect(formatAge(7300)).toBe("2h");
  });

  it("formats table figures: compact dollars, bps and days with one decimal", () => {
    expect(formatCompactUsd(950)).toBe("$950");
    expect(formatCompactUsd(18_000)).toBe("$18k");
    expect(formatCompactUsd(250_400)).toBe("$250k");
    expect(formatCompactUsd(2_540_000)).toBe("$2.5M");
    expect(formatCompactUsd(1_230_000_000)).toBe("$1.2B");
    expect(formatBps(43)).toBe("43.0 bps");
    expect(formatBps(25.46)).toBe("25.5 bps");
    expect(formatBps(1834.24)).toBe("1,834 bps");
    expect(formatDecimalDays(2.986)).toBe("3.0 days");
    expect(formatDecimalDays(1.02)).toBe("1.0 day");
    expect(formatDecimalDays(2.986, { short: true })).toBe("3.0d");
  });
});

describe("wallet balances", () => {
  it("converts lamports and token units without float drift", () => {
    expect(lamportsToSol(1_250_000_000)).toBe(1.25);
    // Two USDC accounts: 40 and 0.5 USDC (6 decimals).
    expect(sumTokenUnits(["40000000", "500000"], 6)).toBe(40.5);
    expect(sumTokenUnits([], 6)).toBe(0);
  });

  it("prices a token from what a dollar amount bought", () => {
    // $1,000 bought 5,000 JUP (6 decimals): $0.20 each.
    expect(tokenPriceUsd(1000, "5000000000", 6)).toBe(0.2);
    // $1,000 bought 16.5 SOL (9 decimals).
    expect(tokenPriceUsd(1000, "16500000000", 9)).toBeCloseTo(60.606, 3);
    expect(tokenPriceUsd(1000, "0", 6)).toBeNull();
  });

  it("values a balance in dollars", () => {
    expect(valueUsd(1.25, 150)).toBe(187.5);
  });

  it("formats token amounts with at least two decimals", () => {
    expect(formatTokenAmount(1.23456789, 4)).toBe("1.2346");
    expect(formatTokenAmount(40, 2)).toBe("40.00");
    expect(formatTokenAmount(1234.5, 2)).toBe("1,234.50");
    expect(formatTokenAmount(0, 4)).toBe("0.00");
  });

  it("shortens token amounts for the header", () => {
    expect(formatTokenAmountShort(1.23456)).toBe("1.23");
    expect(formatTokenAmountShort(9_999.99)).toBe("9,999.99");
    expect(formatTokenAmountShort(12_345.6)).toBe("12.3k");
    expect(formatTokenAmountShort(9_000_003.43)).toBe("9M");
  });
});

describe("one-click hedge", () => {
  it("turns dollars into raw token units, rounding down", () => {
    expect(usdToUnits(10, 6)).toBe(10_000_000n);
    expect(usdToUnits(12.3456789, 6)).toBe(12_345_678n);
    expect(usdToUnits(0.0000001, 6)).toBe(0n);
  });

  it("needs the size in USDC twice: the spot buy and the Phoenix margin", () => {
    expect(hedgeUsdcUnits(10)).toBe(20_000_000n);
    expect(hedgeUsdcUnits(1_000.5)).toBe(2_001_000_000n);
  });

  it("sizes the short in whole Phoenix lots, never above the dollar amount", () => {
    // $10 at $60.77 = 0.16455… SOL; SOL lots are 0.01.
    expect(baseUnitsForUsd(10, 60.77, 2)).toBe("0.16");
    // JUP lots are whole tokens.
    expect(baseUnitsForUsd(10, 0.3337, 0)).toBe("29");
    // TSLA lots are 0.001 shares.
    expect(baseUnitsForUsd(1_000, 356.49, 3)).toBe("2.805");
    // Under one lot: nothing to short.
    expect(baseUnitsForUsd(1, 356.49, 2)).toBe("0");
    // PUMP, kBONK, kPEPE and kSHIB trade in lots of 100 (baseLotsDecimals −2).
    expect(baseUnitsForUsd(10, 0.00185, -2)).toBe("5400");
    expect(baseUnitsForUsd(0.1, 0.00185, -2)).toBe("0");
  });

  it("writes a market's lot size from its lot decimals", () => {
    expect(lotSize(2)).toBe("0.01");
    expect(lotSize(0)).toBe("1");
    expect(lotSize(-2)).toBe("100");
  });

  it("caps a buy-back's fill price 1% over the mark", () => {
    expect(buyPriceLimitUsd(60, 100)).toBeCloseTo(60.6, 12);
  });

  it("withdraws the hedge's margin and result, priced at the worst fill the close allows", () => {
    // $10 margin, short 0.16 SOL from $61.95, bought back at most at $62.62, $0.01 funding received.
    const usd = closeWithdrawUsd({ marginUsd: 10, entryUsd: 61.95, exitLimitUsd: 62.62, size: 0.16, fundingUsd: 0.01, takerFeeRate: 0.00035 });
    expect(usd).toBeCloseTo(10 - 0.1072 + 0.01 - 0.003506720, 9);
    // A loss beyond the margin leaves nothing to withdraw.
    expect(closeWithdrawUsd({ marginUsd: 1, entryUsd: 50, exitLimitUsd: 70, size: 1, fundingUsd: 0, takerFeeRate: 0 })).toBe(0);
  });

  it("caps a short's fill price 1% under the mark", () => {
    expect(sellPriceLimitUsd(60, 100)).toBeCloseTo(59.4, 12);
    expect(sellPriceLimitUsd(356.49, 50)).toBeCloseTo(354.70755, 9);
  });

  it("prices the network fee: 5,000 lamports a signature plus the priority fee", () => {
    // 100,000 micro-lamports per CU × 363,000 CU = 36,300 lamports.
    expect(networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: 100_000, computeUnitLimit: 363_000 })).toBe(41_300);
    // Partial lamports round up, as the runtime charges them.
    expect(networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: 1, computeUnitLimit: 1 })).toBe(5_001);
    expect(networkFeeLamports({ signatures: 1, computeUnitPriceMicroLamports: 0, computeUnitLimit: 1_400_000 })).toBe(5_000);
  });

  it("sets the compute limit 50% above what the simulation used, within Solana's maximum", () => {
    expect(computeUnitLimitFor(302_368)).toBe(453_552);
    // The first live hedge simulated 222,447 units and used 254,311 on-chain (+14%).
    expect(computeUnitLimitFor(222_447)).toBeGreaterThan(254_311 * 1.25);
    expect(computeUnitLimitFor(1_000_000)).toBe(1_400_000);
  });

  it("writes raw token units exactly, so a shortfall is never rounded away", () => {
    expect(formatUnits(15_000_000n, 6)).toBe("15");
    expect(formatUnits(3_997_186n, 9)).toBe("0.003997186");
    expect(formatUnits(1_234_500_000n, 6)).toBe("1,234.5");
    expect(formatUnits(4_000n, 6)).toBe("0.004");
    expect(formatUnits(0n, 9)).toBe("0");
  });

  it("reports how much of the spot leg the short leaves unhedged", () => {
    // 0.161500645 SOL bought, 0.16 SOL shorted in 0.01 lots.
    expect(unhedgedUnits(0.161500645, 0.16)).toBeCloseTo(0.001500645, 12);
    expect(unhedgedUnits(0.15, 0.16)).toBeCloseTo(-0.01, 12);
  });

  it("reports how much is missing, or nothing", () => {
    expect(shortfallUnits(5_000_000n, 20_000_000n)).toBe(15_000_000n);
    expect(shortfallUnits(20_000_000n, 20_000_000n)).toBe(0n);
    expect(shortfallUnits(30_000_000n, 20_000_000n)).toBe(0n);
  });
});

describe("portfolio", () => {
  it("measures how far the mark is from liquidation", () => {
    // Short SOL: mark $61.89, liquidation $183.27.
    expect(liquidationDistance(61.89, 183.27)).toBeCloseTo(1.96122, 5);
    // Long: liquidation below the mark.
    expect(liquidationDistance(100, 80)).toBeCloseTo(0.2, 12);
  });

  it("counts the days left until funding pays back the fees", () => {
    expect(remainingBreakEvenDays({ feesUsd: 0.06, earnedUsd: 0.02, dailyUsd: 0.01 })).toBeCloseTo(4, 12);
    expect(remainingBreakEvenDays({ feesUsd: 0.06, earnedUsd: 0.08, dailyUsd: 0.01 })).toBe(0);
    expect(remainingBreakEvenDays({ feesUsd: 0.06, earnedUsd: 0, dailyUsd: -0.01 })).toBeNull();
  });

  it("annualises a return only after a full day", () => {
    expect(annualisedReturn({ pnlUsd: 1, capitalUsd: 1_000, days: 7 })).toBeCloseTo(0.052142857, 8);
    expect(annualisedReturn({ pnlUsd: 1, capitalUsd: 1_000, days: 0.5 })).toBeNull();
    expect(annualisedReturn({ pnlUsd: 1, capitalUsd: 0, days: 7 })).toBeNull();
  });

  it("counts down to the next hourly funding payment", () => {
    expect(secondsToNextHour(Date.UTC(2026, 11, 9, 14, 37, 0) / 1000)).toBe(23 * 60);
    expect(secondsToNextHour(Date.UTC(2026, 11, 9, 15, 0, 0) / 1000)).toBe(3_600);
    expect(formatMinutes(23 * 60)).toBe("23m");
    expect(formatMinutes(30)).toBe("1m");
    expect(formatMinutes(3_600)).toBe("60m");
  });

  const H = 3_600;
  const at = (hour: number, equityUsd: number) => ({ takenAt: 1_796_000_400 + hour * H, equityUsd });

  it("draws the equity line and area by time in the design's 600 × 160 frame", () => {
    expect(chartSegments([at(0, 1), at(1, 2), at(2, 3)])).toEqual([
      { line: "M0.0 150.0 L300.0 85.0 L600.0 20.0", area: "M0.0 150.0 L300.0 85.0 L600.0 20.0 L600.0 160 L0.0 160 Z", dot: null },
    ]);
    // A flat series sits on the baseline instead of dividing by zero.
    expect(chartSegments([at(0, 5), at(1, 5)])[0].line).toBe("M0.0 150.0 L600.0 150.0");
  });

  it("breaks the line where hourly snapshots are missing instead of drawing over the gap", () => {
    // Hours 0–1 recorded, 2–3 missing, 4 alone, 5 missing, 6 recorded with a live point 20 minutes later.
    const segments = chartSegments([at(0, 10), at(1, 12), at(4, 11), at(6, 14), { takenAt: at(6, 0).takenAt + 1_200, equityUsd: 13 }]);
    expect(segments).toHaveLength(3);
    expect(segments[0].line).toBe("M0.0 150.0 L94.7 85.0");
    expect(segments[1]).toEqual({ line: "M378.9 117.5", area: "M378.9 117.5 L378.9 160 L378.9 160 Z", dot: [378.9, 117.5] });
    expect(segments[2].dot).toBeNull();
    expect(chartSegments([])).toEqual([]);
  });

  it("counts the hours recorded out of the hours the series spans", () => {
    expect(hoursRecorded([at(0, 0), at(1, 0), at(4, 0), at(6, 0)].map((p) => p.takenAt))).toEqual({ recorded: 4, total: 7 });
    expect(hoursRecorded([at(0, 0).takenAt, at(0, 0).takenAt + 1_200])).toEqual({ recorded: 1, total: 1 });
    expect(hoursRecorded([])).toEqual({ recorded: 0, total: 0 });
  });
});

describe("portfolio formatting", () => {
  it("keeps two significant digits for amounts under a dollar, so funding and fees don't read $0.00", () => {
    expect(formatUsdFine(0.00394)).toBe("$0.0039");
    expect(formatUsdFine(0.000128731, { signed: true })).toBe("+$0.00013");
    expect(formatUsdFine(-0.0187)).toBe("\u2212$0.019");
    expect(formatUsdFine(0.5)).toBe("$0.50");
    expect(formatUsdFine(19.81907)).toBe("$19.82");
    expect(formatUsdFine(0)).toBe("$0");
  });

  it("writes a time like the design: day, short month, year, 24-hour clock", () => {
    expect(formatDateTime(1_796_825_849, "UTC")).toBe("9 Dec 2026, 14:17");
  });
});

describe("loadedAccountsDataLimitFor", () => {
  it("allows 20% over the account data the simulation loaded", () => {
    // A $10 SOL hedge loads ≈ 12.3 MB, mostly Phoenix's accounts.
    expect(loadedAccountsDataLimitFor(12_320_121)).toBe(14_784_146);
  });

  it("caps at Solana's 64 MiB, and uses it when the RPC didn't report a size", () => {
    expect(MAX_LOADED_ACCOUNTS_DATA_BYTES).toBe(67_108_864);
    expect(loadedAccountsDataLimitFor(60_000_000)).toBe(67_108_864);
    expect(loadedAccountsDataLimitFor(null)).toBe(67_108_864);
  });
});

describe("funding intervals and venue rounding", () => {
  it("normalises each leg to its own funding interval before comparing", () => {
    // Binance 0.01% per 8h and Hyperliquid 0.00125% per 1h are the same hourly rate.
    expect(hourlyRateFromPercent(0.01, 8)).toBeCloseTo(0.0000125, 12);
    expect(hourlyRateFromPercent(0.00125, 1)).toBeCloseTo(0.0000125, 12);
    // 0.02% per 4h (some Bybit markets) is twice that.
    expect(hourlyRateFromPercent(0.02, 4)).toBeCloseTo(0.00005, 12);
  });

  it("spots rates rounded to 0.0001% steps", () => {
    const rounded = [0.0012, -0.0018, 0.0011, 0.0003, 0.0004, 0.0005, 0.0013, -0.0001, 0.0002, 0.0007];
    expect(isQuantised(rounded, 0.0001)).toBe(true);
    // Full precision, as Hyperliquid reports.
    expect(isQuantised([...rounded.slice(1), -0.00153912], 0.0001)).toBe(false);
    // Too few non-zero rates to tell.
    expect(isQuantised([0.0012, 0, 0], 0.0001)).toBe(false);
  });
});

describe("portfolio totals", () => {
  it("adds up the capital open hedges tie up: spot cost plus USDC margin", () => {
    // Two $10 hedges: $10 spot + $10 margin each.
    expect(hedgedCapitalUsd([{ spotCostUsd: 10, marginUsd: 10 }, { spotCostUsd: 10, marginUsd: 10 }])).toBe(40);
    expect(hedgedCapitalUsd([])).toBe(0);
  });

  it("annualises return on capital only after a full day", () => {
    const held = { fundingUsd: 0.6, feesUsd: 0.2, capitalUsd: 32 };
    expect(returnOnCapitalSoFar({ ...held, holdDays: 0.5 })).toBeNull();
    expect(returnOnCapitalSoFar({ ...held, holdDays: 2 })).toBeCloseTo((0.4 / 32) * (365 / 2), 12);
    expect(returnOnCapitalSoFar({ ...held, capitalUsd: 0, holdDays: 2 })).toBeNull();
  });
});

import { usdcMarginUsd } from "@/lib/math";

describe("usdcMarginUsd", () => {
  it("is the hedge size, so the spot plus the margin is the 2× capital", () => {
    expect(usdcMarginUsd(1_000)).toBe(1_000);
    expect(usdcMarginUsd(12.5) + 12.5).toBe(standardCapitalUsd(12.5));
  });
});
