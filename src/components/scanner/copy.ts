// Page copy shared by the scanners and their loading fallbacks (server and client).
import { formatInteger } from "@/lib/math";
import { HOLD_DAYS } from "@/lib/venues";

export type ScannerCopy = { title: string; text: string };

export const SPOT_COPY: ScannerCopy = {
  title: "Spot + perp",
  text:
    "Buy a coin on Jupiter and short the same amount on Phoenix. Price moves cancel out, and you collect the funding shorts are paid every hour. " +
    `Ranked by net APR after fees for a ${formatInteger(HOLD_DAYS)} day hold.`,
};
