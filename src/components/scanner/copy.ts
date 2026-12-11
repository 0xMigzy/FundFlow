// Page copy shared by the scanners and their loading fallbacks (server and client).

export type ScannerCopy = {
  title: string;
  text: string;
  /** A smaller second line under the text. */
  note?: string;
};

export const EARN_COPY: ScannerCopy = {
  title: "Earn",
  text: "Earn hourly funding through price-neutral hedges. Buy on Jupiter and short on Phoenix in a single transaction to minimise price exposure.",
};
