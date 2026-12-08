// US equity core session (NYSE/Nasdaq): 9:30 a.m. to 4:00 p.m. ET on trading days.
// Holidays and 1:00 p.m. early closes from https://www.nyse.com/trade/hours-calendars
// (published through 2028). Outside those years only weekends are treated as closed.

const HOLIDAYS = new Set([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19",
  "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18",
  "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
  "2028-01-17", "2028-02-21", "2028-04-14", "2028-05-29", "2028-06-19", "2028-07-04",
  "2028-09-04", "2028-11-23", "2028-12-25",
]);

const EARLY_CLOSES = new Set(["2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]);

const OPEN_MINUTE = 9 * 60 + 30;
const CLOSE_MINUTE = 16 * 60;
const EARLY_CLOSE_MINUTE = 13 * 60;

const NEW_YORK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** True while the US stock market's core session is open. */
export function isUsStockMarketOpen(at: Date): boolean {
  const parts = Object.fromEntries(NEW_YORK.formatToParts(at).map((p) => [p.type, p.value]));
  if (parts.weekday === "Sat" || parts.weekday === "Sun") return false;
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  if (HOLIDAYS.has(day)) return false;
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  const close = EARLY_CLOSES.has(day) ? EARLY_CLOSE_MINUTE : CLOSE_MINUTE;
  return minute >= OPEN_MINUTE && minute < close;
}
