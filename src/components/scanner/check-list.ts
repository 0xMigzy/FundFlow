// The CoinGecko checks of a Spot + perp hedge as a list of pass / warn / no-data
// lines: small pills in the table, a list in the hedge dialog. With a margin
// token, exit liquidity and peg are the token's (it is what you sell to get out).
import type { EfficientOption } from "@/lib/efficient-option";
import { marginExitThin } from "@/lib/efficient-option";
import { basisText, LASTING_LABEL, medianText, type HedgeChecks } from "@/lib/hedge-checks";
import { formatCompactUsd, formatPercent } from "@/lib/math";

export type CheckState = "pass" | "warn" | "none";

export type CheckLine = {
  key: "lasting" | "exit" | "basis" | "peg";
  /** "Will it last", "Exit liquidity", "Entry basis", "JitoSOL peg". */
  label: string;
  /** The pill's word: "Lasts", "Exit", "Basis", "Peg". */
  short: string;
  state: CheckState;
  /** The figure in plain words, without "via CoinGecko". */
  detail: string;
};

export const CHECK_STATE_WORD: Record<CheckState, string> = { pass: "OK", warn: "Check", none: "No data" };

const NO_DATA = "No data";

export function hedgeCheckList(
  checks: HedgeChecks,
  opts: {
    /** The margin token, or null for USDC margin. */
    margin: Pick<EfficientOption, "margin" | "peg" | "exitLiquidityUsd" | "exchangeRate"> | null;
    /** A tokenised stock: its peg to the stock is checked. */
    tokenised: boolean;
    amountUsd: number;
  }
): CheckLine[] {
  const { lasting, exitLiquidity, basis, peg } = checks;
  const { margin } = opts;
  const lines: CheckLine[] = [
    {
      key: "lasting",
      label: "Will it last",
      short: "Lasts",
      state: lasting ? (lasting.verdict === "phoenixOnly" ? "warn" : "pass") : "none",
      detail: lasting ? `${LASTING_LABEL[lasting.verdict]}. ${medianText(lasting)}.` : "No data: under 3 ranked venues list it.",
    },
  ];

  if (margin) {
    const x = margin.exitLiquidityUsd;
    const thin = x !== null && marginExitThin(x, opts.amountUsd);
    lines.push({
      key: "exit",
      label: "Exit liquidity",
      short: "Exit",
      state: x === null ? "none" : thin ? "warn" : "pass",
      detail: x === null ? NO_DATA : `${thin ? "Thin: " : ""}${formatCompactUsd(x)} of ${margin.margin} in the top Solana pools.`,
    });
  } else {
    lines.push({
      key: "exit",
      label: "Exit liquidity",
      short: "Exit",
      state: exitLiquidity ? (exitLiquidity.thin ? "warn" : "pass") : "none",
      detail: exitLiquidity
        ? `${exitLiquidity.thin ? "Thin: " : ""}${formatCompactUsd(exitLiquidity.liquidityUsd)} in the top Solana pools; this hedge is ${formatPercent(exitLiquidity.share, { decimals: 2 })} of it.`
        : NO_DATA,
    });
  }

  lines.push({
    key: "basis",
    label: "Entry basis",
    short: "Basis",
    state: basis ? (basis.flagged ? "warn" : "pass") : "none",
    detail: basis ? `${basisText(basis)}${basis.flagged ? ": the short starts below spot" : ""}.` : NO_DATA,
  });

  if (margin) {
    lines.push({
      key: "peg",
      label: `${margin.margin} peg`,
      short: "Peg",
      state: margin.peg ? (margin.peg.flagged ? "warn" : "pass") : "none",
      detail: margin.peg
        ? `${margin.margin} is ${formatPercent(margin.peg.gap, { signed: true, decimals: 2 })} from ${margin.exchangeRate === null ? "its underlying" : "its underlying × the stake pool's rate"}.`
        : NO_DATA,
    });
  } else if (opts.tokenised) {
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
