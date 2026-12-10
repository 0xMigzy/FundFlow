// Page copy shared by the scanners and their loading fallbacks (server and client).
import { formatInteger } from "@/lib/math";
import { HOLD_DAYS } from "@/lib/venues";

export type ScannerCopy = { title: string; text: string; tight?: boolean };

export const SPOT_COPY: ScannerCopy = {
  title: "Spot + perp",
  text:
    "Buy a coin on Jupiter and short the same amount on Phoenix. Price moves cancel out, and you collect the funding shorts are paid every hour. " +
    `Ranked by net APR after fees for a ${formatInteger(HOLD_DAYS)} day hold.`,
};

export const PAIR_COPY: ScannerCopy = {
  title: "Perp + perp funding scanner",
  tight: true,
  text:
    "The same coin can pay different funding on two venues. Short it where the pay is high and long it where it is low, with one leg always on a Solana venue. " +
    "You place both trades yourself; FundFlow only finds them.",
};
