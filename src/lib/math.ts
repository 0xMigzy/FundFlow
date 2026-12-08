// All numbers shown in the UI are computed here. Rates are fractions: 0.0001 = 0.01%.

const HOURS_PER_YEAR = 24 * 365;

/** Funding APR = hourly rate × 24 × 365 (see /methodology). Sign is kept: negative means shorts pay longs. */
export function fundingAprFromHourlyRate(hourlyRate: number): number {
  return hourlyRate * HOURS_PER_YEAR;
}
