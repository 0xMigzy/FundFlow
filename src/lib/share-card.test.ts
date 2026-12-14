import { describe, expect, it } from "vitest";

import type { HistoryRow } from "./portfolio";
import { curveLayout, DEFAULT_SHARE_TOGGLES, formatHeld, fundingCurve, portfolioShareSubject, shareCaption, shareCard, xIntentUrl, type ShareSubject } from "./share-card";

// A month-old SOL hedge: $10,000 in, +$128.40 net.
const subject: ShareSubject = {
  symbol: "SOL",
  status: "active",
  netPnlUsd: 128.4,
  fundingPending: false,
  capitalUsd: 10_000,
  heldSeconds: 30 * 86_400 + 5_000,
  leverage: 1,
  curve: [],
};
const hidden = { pnl: false, capital: false, held: false, leverage: false };

const funding = (time: number, amountUsd: number, symbol = "SOL"): HistoryRow => ({ kind: "funding", time, symbol, amountUsd, signature: null, source: "Phoenix", side: "short" });

describe("formatHeld", () => {
  it("rounds down to the largest whole unit, singular for one", () => {
    expect(formatHeld(20)).toBe("1 minute");
    expect(formatHeld(45 * 60 + 59)).toBe("45 minutes");
    expect(formatHeld(3_600)).toBe("1 hour");
    expect(formatHeld(5 * 3_600 + 3_599)).toBe("5 hours");
    expect(formatHeld(86_400)).toBe("1 day");
    expect(formatHeld(30 * 86_400 + 5_000)).toBe("30 days");
  });
});

describe("shareCard", () => {
  it("leads with signed net earnings and the return on capital, then the chosen stats", () => {
    expect(shareCard(subject, DEFAULT_SHARE_TOGGLES)).toEqual({
      title: "SOL · Cash & carry",
      status: "Active",
      label: "Net earnings",
      headline: "+$128.40",
      tone: "positive",
      subline: "+1.28% ROC",
      stats: [
        { label: "Capital", value: "$10,000" },
        { label: "Time held", value: "30 days" },
        { label: "Leverage", value: "1×" },
      ],
      note: null,
      curve: null,
    });
  });

  it("leads with the return when dollars are hidden, and drops hidden stats", () => {
    const card = shareCard({ ...subject, status: "closed", netPnlUsd: -43 }, { ...hidden, held: true });
    expect(card).toMatchObject({ status: "Closed", label: "Return on capital", headline: "−0.43%", tone: "negative", subline: null, stats: [{ label: "Time held", value: "30 days" }] });
    expect(JSON.stringify(card)).not.toContain("$");
  });

  it("says when funding is still pending, and has no leverage for the whole portfolio", () => {
    const card = shareCard({ ...subject, symbol: null, leverage: null, fundingPending: true }, DEFAULT_SHARE_TOGGLES);
    expect(card.title).toBe("Portfolio · Cash & carry");
    expect(card.stats.map((s) => s.label)).toEqual(["Capital", "Time held"]);
    expect(card.note).toBe("Excludes funding Phoenix hasn't reported yet");
  });

  it("charts funding only from enough real payments", () => {
    const curve = [
      { time: 1, usd: 1 },
      { time: 2, usd: 2 },
    ];
    expect(shareCard({ ...subject, curve }, DEFAULT_SHARE_TOGGLES).curve).toBeNull();
    expect(shareCard({ ...subject, curve: [...curve, { time: 3, usd: 2.5 }] }, DEFAULT_SHARE_TOGGLES).curve).toHaveLength(3);
  });
});

describe("shareCaption", () => {
  it("says the shown metrics in one post", () => {
    expect(shareCaption(subject, DEFAULT_SHARE_TOGGLES, "fundflow.app")).toBe(
      "Collecting SOL funding with cash & carry on FundFlow. +$128.40 net (+1.28% return on capital) on $10,000 at 1× over 30 days. Powered by Solana. fundflow.app"
    );
  });

  it("leaves out every hidden metric", () => {
    const caption = shareCaption({ ...subject, status: "closed", netPnlUsd: -43 }, { ...hidden, held: true }, null);
    expect(caption).toBe("Collected SOL funding with cash & carry on FundFlow. −0.43% return on capital over 30 days. Powered by Solana.");
    expect(caption).not.toContain("$");
  });

  it("flags a net figure missing its pending funding", () => {
    expect(shareCaption({ ...subject, symbol: null, leverage: null, fundingPending: true }, { ...hidden, pnl: true }, null)).toBe(
      "Collecting funding with cash & carry on FundFlow. +$128.40 net (+1.28% return on capital) before pending funding. Powered by Solana."
    );
  });

  it("goes to X's compose page encoded", () => {
    expect(xIntentUrl("+1.28% & more")).toBe("https://x.com/intent/post?text=%2B1.28%25%20%26%20more");
  });
});

describe("fundingCurve", () => {
  const history = [funding(400, -0.1), funding(100, 0.5), funding(250, 0.25), funding(300, 9, "BTC"), funding(50, 7), funding(900, 3)];

  it("sums one market's payments while the position was open, oldest first", () => {
    expect(fundingCurve(history, { symbol: "SOL", from: 100, to: 800 })).toEqual([
      { time: 100, usd: 0.5 },
      { time: 250, usd: 0.75 },
      { time: 400, usd: expect.closeTo(0.65, 12) },
    ]);
  });

  it("covers every market for the portfolio, and has nothing with fewer than three payments", () => {
    expect(fundingCurve(history, { symbol: null, from: 0, to: null }).map((p) => p.time)).toEqual([50, 100, 250, 300, 400, 900]);
    expect(fundingCurve(history, { symbol: "SOL", from: 300, to: null })).toEqual([]);
  });
});

describe("curveLayout", () => {
  const box = { x: 10, y: 20, width: 100, height: 50 };

  it("spreads time across and keeps $0 in range", () => {
    const { points, zeroY } = curveLayout(
      [
        { time: 0, usd: 1 },
        { time: 50, usd: 2 },
        { time: 100, usd: 4 },
      ],
      box
    );
    expect(points).toEqual([
      [10, 57.5],
      [60, 45],
      [110, 20],
    ]);
    expect(zeroY).toBe(70);
  });

  it("puts a loss below $0", () => {
    const { points, zeroY } = curveLayout(
      [
        { time: 0, usd: 1 },
        { time: 1, usd: -1 },
        { time: 2, usd: -3 },
      ],
      box
    );
    expect(zeroY).toBe(32.5);
    expect(points[2]).toEqual([110, 70]);
  });
});

describe("portfolioShareSubject", () => {
  const base = { cards: [], closedPositions: [], unrealisedPnlUsd: 0, realisedPnlUsd: 0, realisedPending: 0, inHedgesUsd: 0, history: [], asOf: 10_000 };
  const position = (openedAt: number, capitalUsd: number) => ({ openedAt, capitalUsd }) as never;

  it("adds unrealised and realised PnL over every position's capital, since the first opened", () => {
    const subject = portfolioShareSubject({
      ...base,
      cards: [position(4_000, 20)],
      closedPositions: [position(1_000, 30)],
      unrealisedPnlUsd: 1.5,
      realisedPnlUsd: -0.5,
      realisedPending: 1,
      inHedgesUsd: 20,
    });
    expect(subject).toEqual({ symbol: null, status: "active", netPnlUsd: 1, fundingPending: true, capitalUsd: 50, heldSeconds: 9_000, leverage: null, curve: [] });
  });

  it("has nothing to share without a position, or while an open one's PnL is unknown", () => {
    expect(portfolioShareSubject(base)).toBeNull();
    expect(portfolioShareSubject({ ...base, cards: [position(1, 1)], unrealisedPnlUsd: null })).toBeNull();
  });
});
