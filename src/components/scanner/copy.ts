// Page copy shared by the scanners and their loading fallbacks (server and client).
import { formatInteger, formatUsd } from "@/lib/math";
import { HOLD_DAYS, PERP_PERP_SIZE_USD } from "@/lib/venues";

export const SPOT_COPY = {
  title: "Spot + perp",
  simpleText:
    "Buy a coin and bet against it by the same amount. The two cancel out, so the price doesn't matter, and you get paid every hour.",
  proText:
    "Buy the coin on Jupiter and short the same amount as a perp on a Solana venue. Price moves cancel out and you collect what shorts are paid. " +
    `Ranked by net APR after perp fees, spot fees and spread for a ${formatInteger(HOLD_DAYS)} day hold.`,
};

export const PAIR_COPY = {
  title: "Perp + perp funding scanner",
  tight: true,
  simpleText:
    "One exchange pays you more than another for the same coin. Bet against it where the pay is high and for it where it is low. You place both trades yourself; FundFlow only finds them.",
  proText:
    `Scan only. Both legs on Solana venues, ${formatUsd(PERP_PERP_SIZE_USD)} per leg. Spread APR is the short leg's funding minus the long leg's. ` +
    "FundFlow never places these trades: the links open each venue.",
};
