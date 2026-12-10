// Page copy shared by the scanners and their loading fallbacks (server and client).
import { formatInteger } from "@/lib/math";
import { HOLD_DAYS } from "@/lib/venues";

export type ScannerCopy = {
  title: string;
  text: string;
  /** A smaller second line under the text. */
  note?: string;
  tight?: boolean;
};

export const HEDGES_COPY: ScannerCopy = {
  title: "Hedges",
  text: "Hold the coin and short the same amount on Phoenix: price moves cancel out, and the short is paid funding every hour.",
  note: `The margin backs the short: a staking token also earns staking, the coin itself ties up less, USDC works on every market. Returns are after fees, assuming a ${formatInteger(HOLD_DAYS)}-day hold.`,
};

export const PAIR_COPY: ScannerCopy = {
  title: "Advanced",
  tight: true,
  text: "Funding spreads · for experienced traders. You place both trades yourself.",
  note: "The same coin can pay different funding on two venues: short it where the pay is high, long it where it is low, with one leg always on a Solana venue. Market data via CoinGecko.",
};
