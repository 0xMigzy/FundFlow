// Page copy shared by the scanners and their loading fallbacks (server and client).
import { formatInteger } from "@/lib/math";
import { HOLD_DAYS } from "@/lib/venues";

export type ScannerCopy = {
  title: string;
  text: string;
  /** A smaller second line under the text. */
  note?: string;
};

export const EARN_COPY: ScannerCopy = {
  title: "Earn",
  text: "Buy the coin on Jupiter and short the same amount on Phoenix, in one transaction. Price moves cancel out, and you collect the funding paid to the short every hour.",
  note: `The USDC margin behind the short ties up twice the size, so return on capital counts both. Returns are after fees, assuming a ${formatInteger(HOLD_DAYS)}-day hold.`,
};
