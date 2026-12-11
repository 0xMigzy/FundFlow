// Page copy shared by the scanners and their loading fallbacks (server and client).

export type ScannerCopy = {
  title: string;
  text: string;
  /** A smaller second line under the text. */
  note?: string;
};

export const EARN_COPY: ScannerCopy = {
  title: "Earn",
  text: "Buy on Jupiter, short on Phoenix, collect funding every hour. Both legs open in one transaction. Pick the hedge that suits your capital.",
};
