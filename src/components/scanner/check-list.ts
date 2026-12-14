// The CoinGecko checks of a spot hedge as a list of pass / warn / no-data
// lines: small pills in the table, a list in the hedge dialog.
import { basisText, LASTING_LABEL, medianText, type HedgeChecks } from "@/lib/hedge-checks";
import { formatCompactUsd, formatPercent } from "@/lib/math";

export type CheckState = "pass" | "warn" | "none";

export type CheckLine = {
  key: "lasting" | "exit" | "basis" | "peg";
  /** "Will it last", "Exit liquidity", "Entry basis", "Stock peg". */
  label: string;
  /** The pill's word: "Lasts", "Exit", "Basis", "Peg". */
  short: string;
  state: CheckState;
  /** The figure in plain words, without "via CoinGecko". */
  detail: string;
};

export const CHECK_STATE_WORD: Record<CheckState, string> = { pass: "Passed", warn: "Warning", none: "No data" };

const NO_DATA = "No data";

export function hedgeCheckList(
  checks: HedgeChecks,
  opts: {
    /** A tokenised stock: its peg to the stock is checked. */
    tokenised: boolean;
  }
): CheckLine[] {
  const { lasting, exitLiquidity, basis, peg } = checks;
  const lines: CheckLine[] = [
    {
      key: "lasting",
      label: "Will it last",
      short: "Lasts",
      state: lasting ? (lasting.verdict === "phoenixOnly" ? "warn" : "pass") : "none",
      detail: lasting ? `${LASTING_LABEL[lasting.verdict]}. ${medianText(lasting)}.` : "No data: fewer than 3 ranked venues list it.",
    },
    {
      key: "exit",
      label: "Exit liquidity",
      short: "Exit",
      state: exitLiquidity ? (exitLiquidity.thin ? "warn" : "pass") : "none",
      detail: exitLiquidity
        ? `${exitLiquidity.thin ? "Thin: " : ""}${formatCompactUsd(exitLiquidity.liquidityUsd)} in the top Solana pools; this hedge is ${formatPercent(exitLiquidity.share, { decimals: 2 })} of it.`
        : NO_DATA,
    },
    {
      key: "basis",
      label: "Entry basis",
      short: "Basis",
      state: basis ? (basis.flagged ? "warn" : "pass") : "none",
      detail: basis ? `${basisText(basis)}${basis.flagged ? ": the short starts below spot" : ""}.` : NO_DATA,
    },
  ];
  if (opts.tokenised) {
    lines.push({
      key: "peg",
      label: "Stock peg",
      short: "Peg",
      state: peg ? (peg.flagged ? "warn" : "pass") : "none",
      detail: peg ? `Peg gap ${formatPercent(peg.gap, { signed: true, decimals: 2 })} between the token and the stock.` : NO_DATA,
    });
  }
  return lines;
}
