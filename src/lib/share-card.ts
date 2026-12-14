// Share PnL: what the 1200×630 earnings card and its caption say for a
// position (or the whole portfolio), given the metrics the person chose to
// show. Pure; Portfolio's share dialog draws it on a canvas. Earnings come
// from actual accounting only (portfolio.ts), never from projected rates.
import { formatLeverage, formatPercent, formatUsd, formatUsdFine } from "@/lib/math";
import { pnlReturn, type ClosedPosition, type HedgeCard, type HistoryRow, type PortfolioView } from "@/lib/portfolio";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
/** Drawn at 2× for a crisp image on high-density screens and after compression. */
export const CARD_PIXEL_RATIO = 2;
/** Fewer funding payments than this make no trend: the card leaves the chart out. */
export const MIN_CURVE_POINTS = 3;

/** Funding collected so far at `time` (unix seconds). */
export type CurvePoint = { time: number; usd: number };

export type ShareSubject = {
  /** Null: the whole portfolio. */
  symbol: string | null;
  status: "active" | "closed";
  netPnlUsd: number;
  /** The net PnL leaves out funding Phoenix hasn't reported yet. */
  fundingPending: boolean;
  capitalUsd: number;
  heldSeconds: number;
  /** Null when there's no single leverage (the whole portfolio, a sale back). */
  leverage: number | null;
  /** Cumulative Phoenix funding, oldest first (fundingCurve). */
  curve: CurvePoint[];
};

/** Which metrics the card and caption show; the return on capital always shows. */
export type ShareToggles = { pnl: boolean; capital: boolean; held: boolean; leverage: boolean };
export const DEFAULT_SHARE_TOGGLES: ShareToggles = { pnl: true, capital: true, held: true, leverage: true };

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** Time held in words, rounded down: "45 minutes", "5 hours", "30 days" (at least "1 minute"). */
export function formatHeld(seconds: number): string {
  if (seconds < 3_600) return plural(Math.max(1, Math.floor(seconds / 60)), "minute");
  if (seconds < 86_400) return plural(Math.floor(seconds / 3_600), "hour");
  return plural(Math.floor(seconds / 86_400), "day");
}

/**
 * Phoenix funding payments on `symbol` (null: every market) between `from`
 * and `to` (null: now), summed up oldest first; empty with fewer than
 * MIN_CURVE_POINTS payments, so the card never draws a trend from too little.
 */
export function fundingCurve(history: readonly HistoryRow[], range: { symbol: string | null; from: number; to: number | null }): CurvePoint[] {
  const payments = history
    .filter((r) => r.kind === "funding" && (range.symbol === null || r.symbol === range.symbol) && r.time >= range.from && (range.to === null || r.time <= range.to))
    .sort((a, b) => a.time - b.time);
  if (payments.length < MIN_CURVE_POINTS) return [];
  let total = 0;
  return payments.map((r) => ({ time: r.time, usd: (total += r.amountUsd) }));
}

/** An open position to share; null while its net PnL is unknown (a price or its short is missing). */
export function openShareSubject(card: HedgeCard, history: readonly HistoryRow[]): ShareSubject | null {
  if (card.netPnlUsd === null) return null;
  return {
    symbol: card.symbol,
    status: "active",
    netPnlUsd: card.netPnlUsd,
    fundingPending: false,
    capitalUsd: card.capitalUsd,
    heldSeconds: card.heldSeconds,
    leverage: card.leverage,
    curve: fundingCurve(history, { symbol: card.symbol, from: card.openedAt, to: null }),
  };
}

export function closedShareSubject(position: ClosedPosition, history: readonly HistoryRow[]): ShareSubject {
  return {
    symbol: position.symbol,
    status: "closed",
    netPnlUsd: position.netPnlUsd,
    fundingPending: position.fundingPending,
    capitalUsd: position.capitalUsd,
    heldSeconds: position.heldSeconds,
    leverage: position.leverage,
    curve: position.short ? fundingCurve(history, { symbol: position.symbol, from: position.openedAt, to: position.closedAt }) : [],
  };
}

/**
 * Every position, open and closed: unrealised plus realised PnL over all the
 * capital they took, since the first opened. Null with no position, or while
 * an open one's PnL is unknown.
 */
export function portfolioShareSubject(view: Pick<PortfolioView, "cards" | "closedPositions" | "unrealisedPnlUsd" | "realisedPnlUsd" | "realisedPending" | "inHedgesUsd" | "history" | "asOf">): ShareSubject | null {
  const opened = [...view.cards, ...view.closedPositions].map((p) => p.openedAt);
  if (view.unrealisedPnlUsd === null || opened.length === 0) return null;
  const firstOpen = Math.min(...opened);
  return {
    symbol: null,
    status: view.cards.length > 0 ? "active" : "closed",
    netPnlUsd: view.unrealisedPnlUsd + view.realisedPnlUsd,
    fundingPending: view.realisedPending > 0,
    capitalUsd: view.inHedgesUsd + view.closedPositions.reduce((s, p) => s + p.capitalUsd, 0),
    heldSeconds: Math.max(0, view.asOf - firstOpen),
    leverage: null,
    curve: fundingCurve(view.history, { symbol: null, from: firstOpen, to: null }),
  };
}

export type ShareCard = {
  /** "SOL · Cash & carry". */
  title: string;
  status: "Active" | "Closed";
  /** What the big figure is. */
  label: "Net earnings" | "Return on capital";
  headline: string;
  tone: "positive" | "negative" | "neutral";
  /** The return on capital under the dollar figure; null when the return leads. */
  subline: string | null;
  stats: { label: string; value: string }[];
  /** Says what the figure leaves out; null when nothing. */
  note: string | null;
  /** Null without enough real history. */
  curve: CurvePoint[] | null;
};

const toneOf = (value: number | null): ShareCard["tone"] => (value === null || value === 0 ? "neutral" : value > 0 ? "positive" : "negative");

const rocText = (subject: ShareSubject) => {
  const roc = pnlReturn(subject.netPnlUsd, subject.capitalUsd);
  return roc === null ? null : formatPercent(roc, { signed: true, decimals: 2 });
};

/** The card's text for `subject` with only the metrics `toggles` allow. Never holds a wallet address or account detail. */
export function shareCard(subject: ShareSubject, toggles: ShareToggles): ShareCard {
  const roc = rocText(subject);
  const stats = [
    toggles.capital ? { label: "Capital", value: formatUsd(subject.capitalUsd) } : null,
    toggles.held ? { label: "Time held", value: formatHeld(subject.heldSeconds) } : null,
    toggles.leverage && subject.leverage !== null ? { label: "Leverage", value: formatLeverage(subject.leverage) } : null,
  ].filter((s) => s !== null);
  return {
    title: `${subject.symbol ?? "Portfolio"} · Cash & carry`,
    status: subject.status === "active" ? "Active" : "Closed",
    label: toggles.pnl ? "Net earnings" : "Return on capital",
    headline: toggles.pnl ? formatUsdFine(subject.netPnlUsd, { signed: true }) : (roc ?? "—"),
    tone: toneOf(toggles.pnl ? subject.netPnlUsd : pnlReturn(subject.netPnlUsd, subject.capitalUsd)),
    subline: toggles.pnl && roc !== null ? `${roc} ROC` : null,
    stats,
    note: subject.fundingPending ? "Excludes funding Phoenix hasn't reported yet" : null,
    curve: subject.curve.length >= MIN_CURVE_POINTS ? subject.curve : null,
  };
}

/**
 * The post text, from the shown metrics only: "Collecting SOL funding with
 * cash & carry on FundFlow. +$128.40 net (+1.28% return on capital) on
 * $10,000 at 1× over 30 days. Powered by Solana. fundflow.app".
 */
export function shareCaption(subject: ShareSubject, toggles: ShareToggles, host: string | null): string {
  const coin = subject.symbol ? `${subject.symbol} ` : "";
  const lead = `${subject.status === "active" ? "Collecting" : "Collected"} ${coin}funding with cash & carry on FundFlow.`;
  const amount = toggles.pnl ? `${formatUsdFine(subject.netPnlUsd, { signed: true })} net` : null;
  const roc = rocText(subject);
  const ret = roc === null ? null : `${roc} return on capital`;
  const main = amount && ret ? `${amount} (${ret})` : (amount ?? ret);
  const sentence =
    main &&
    [
      main,
      toggles.capital && `on ${formatUsd(subject.capitalUsd)}`,
      toggles.leverage && subject.leverage !== null && `at ${formatLeverage(subject.leverage)}`,
      toggles.held && `over ${formatHeld(subject.heldSeconds)}`,
      subject.fundingPending && "before pending funding",
    ]
      .filter(Boolean)
      .join(" ") + ".";
  return [lead, sentence, "Powered by Solana.", host].filter(Boolean).join(" ");
}

/** X's compose page with `caption` filled in (X can't take an image this way). */
export function xIntentUrl(caption: string): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(caption)}`;
}

/**
 * The curve's points in a `box` on the card: time across, funding up, the
 * vertical range always including $0 (`zeroY`) so a loss reads as one.
 */
export function curveLayout(curve: readonly CurvePoint[], box: { x: number; y: number; width: number; height: number }): { points: [number, number][]; zeroY: number } {
  const times = curve.map((p) => p.time);
  const values = curve.map((p) => p.usd);
  const [t0, t1] = [Math.min(...times), Math.max(...times)];
  const [low, high] = [Math.min(0, ...values), Math.max(0, ...values)];
  const y = (usd: number) => (high === low ? box.y + box.height / 2 : box.y + ((high - usd) / (high - low)) * box.height);
  const x = (time: number, i: number) => box.x + (t1 === t0 ? (curve.length > 1 ? i / (curve.length - 1) : 0) : (time - t0) / (t1 - t0)) * box.width;
  return { points: curve.map((p, i) => [x(p.time, i), y(p.usd)]), zeroY: y(0) };
}
