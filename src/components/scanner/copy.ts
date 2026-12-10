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

export const SPOT_COPY: ScannerCopy = {
  title: "Spot + perp",
  text: "Buy on Jupiter, short on Phoenix, collect funding every hour.",
  note: `Ranked by net APR after fees, assuming a ${formatInteger(HOLD_DAYS)}-day hold.`,
};

export const PAIR_COPY: ScannerCopy = {
  title: "Perp + perp funding scanner",
  tight: true,
  text:
    "The same coin can pay different funding on two venues. Short it where the pay is high and long it where it is low, with one leg always on a Solana venue. " +
    "You place both trades yourself; FundFlow only finds them.",
};
