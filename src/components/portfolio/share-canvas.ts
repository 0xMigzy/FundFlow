// Draws the Share PnL card (src/lib/share-card.ts) on a canvas: 1200×630 at
// CARD_PIXEL_RATIO. Every image is same-origin (FundFlow's wordmark, the coin
// logo through Next's image optimizer) so the canvas stays exportable.
import { CARD_HEIGHT, CARD_PIXEL_RATIO, CARD_WIDTH, curveLayout, type ShareCard } from "@/lib/share-card";

export type CardTheme = "light" | "dark";

/** globals.css's tokens for each theme (text colours at WCAG AA on the background). */
const PALETTE = {
  light: { background: "#ffffff", foreground: "#0f172a", muted: "#475569", border: "#e2e8f0", positive: "#047a4c", negative: "#b42318", curveFill: "rgba(4,122,76,0.08)" },
  dark: { background: "#0b0d11", foreground: "#f1f5f9", muted: "#b0bac9", border: "#2a313d", positive: "#14f195", negative: "#ff8a80", curveFill: "rgba(20,241,149,0.08)" },
} as const;
/** Solana's purple to green, as a thin line only. */
const ACCENT = ["#9945ff", "#14f195"] as const;

const PAD = 64;
const CHART = { x: 680, y: 236, width: 456, height: 200 };

const images = new Map<string, Promise<HTMLImageElement | null>>();

/** A same-origin image, loaded once per page; null when it doesn't load (the card goes without it). */
export function loadImage(src: string): Promise<HTMLImageElement | null> {
  let image = images.get(src);
  if (!image) {
    const { promise, resolve } = Promise.withResolvers<HTMLImageElement | null>();
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
    image = promise;
    images.set(src, image);
  }
  return image;
}

/** A CoinGecko logo through Next's image optimizer (next.config.ts images.remotePatterns): same-origin, so drawable and exportable. */
export const sameOriginLogo = (url: string) => `/_next/image?url=${encodeURIComponent(url)}&w=128&q=75`;

/** The page's Inter (next/font's `--font-sans` stack), loaded in the weights the card uses. */
export async function cardFont(): Promise<string> {
  const family = getComputedStyle(document.documentElement).getPropertyValue("--font-sans").trim() || getComputedStyle(document.body).fontFamily;
  await Promise.all(["400", "500", "600", "700"].map((weight) => document.fonts.load(`${weight} 32px ${family}`).catch(() => [])));
  return family;
}

export function drawShareCard(
  canvas: HTMLCanvasElement,
  card: ShareCard,
  assets: { theme: CardTheme; font: string; wordmark: HTMLImageElement | null; coin: HTMLImageElement | null; host: string | null }
): void {
  canvas.width = CARD_WIDTH * CARD_PIXEL_RATIO;
  canvas.height = CARD_HEIGHT * CARD_PIXEL_RATIO;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const c = PALETTE[assets.theme];
  const font = (weight: number, size: number) => `${weight} ${size}px ${assets.font}`;
  const text = (value: string, x: number, y: number, style: { weight: number; size: number; color: string; align?: CanvasTextAlign }) => {
    ctx.font = font(style.weight, style.size);
    ctx.fillStyle = style.color;
    ctx.textAlign = style.align ?? "left";
    ctx.fillText(value, x, y);
  };
  const tone = card.tone === "positive" ? c.positive : card.tone === "negative" ? c.negative : c.foreground;

  ctx.setTransform(CARD_PIXEL_RATIO, 0, 0, CARD_PIXEL_RATIO, 0, 0);
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = c.background;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  const accent = ctx.createLinearGradient(0, 0, CARD_WIDTH, 0);
  accent.addColorStop(0, ACCENT[0]);
  accent.addColorStop(1, ACCENT[1]);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, CARD_WIDTH, 4);

  // Header: wordmark (or its name), status.
  if (assets.wordmark) {
    const height = 28;
    ctx.drawImage(assets.wordmark, PAD, 56, (assets.wordmark.naturalWidth / assets.wordmark.naturalHeight) * height, height);
  } else {
    text("FundFlow", PAD, 80, { weight: 700, size: 28, color: c.foreground });
  }
  ctx.font = font(500, 20);
  const statusWidth = ctx.measureText(card.status).width;
  ctx.fillStyle = card.status === "Active" ? c.positive : c.muted;
  ctx.beginPath();
  ctx.arc(CARD_WIDTH - PAD - statusWidth - 16, 70, 5, 0, Math.PI * 2);
  ctx.fill();
  text(card.status, CARD_WIDTH - PAD, 77, { weight: 500, size: 20, color: c.muted, align: "right" });

  // Market.
  let titleX = PAD;
  if (assets.coin) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(PAD + 22, 160, 22, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(assets.coin, PAD, 138, 44, 44);
    ctx.restore();
    titleX += 60;
  }
  text(card.title, titleX, 170, { weight: 600, size: 30, color: c.foreground });

  // The figure.
  text(card.label, PAD, 262, { weight: 500, size: 22, color: c.muted });
  text(card.headline, PAD, 356, { weight: 700, size: 92, color: tone });
  if (card.subline) text(card.subline, PAD, 410, { weight: 600, size: 30, color: tone });
  if (card.note) text(card.note, PAD, card.subline ? 450 : 410, { weight: 400, size: 18, color: c.muted });

  // Funding collected, from Phoenix's payments.
  if (card.curve) {
    text("Funding collected", CHART.x, CHART.y - 22, { weight: 500, size: 18, color: c.muted });
    const { points, zeroY } = curveLayout(card.curve, CHART);
    ctx.strokeStyle = c.border;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.moveTo(CHART.x, zeroY);
    ctx.lineTo(CHART.x + CHART.width, zeroY);
    ctx.stroke();
    ctx.setLineDash([]);
    const line = new Path2D();
    points.forEach(([x, y], i) => (i === 0 ? line.moveTo(x, y) : line.lineTo(x, y)));
    const area = new Path2D(line);
    area.lineTo(points[points.length - 1][0], zeroY);
    area.lineTo(points[0][0], zeroY);
    area.closePath();
    ctx.fillStyle = c.curveFill;
    ctx.fill(area);
    const last = card.curve[card.curve.length - 1].usd;
    ctx.strokeStyle = last < 0 ? c.negative : c.positive;
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke(line);
  }

  // Stats.
  card.stats.forEach((stat, i) => {
    const x = PAD + i * 220;
    text(stat.label, x, 500, { weight: 400, size: 18, color: c.muted });
    text(stat.value, x, 536, { weight: 600, size: 28, color: c.foreground });
  });

  // Footer.
  ctx.fillStyle = c.border;
  ctx.fillRect(PAD, 562, CARD_WIDTH - 2 * PAD, 1);
  text("Jupiter × Phoenix  ·  Built on Solana", PAD, 600, { weight: 500, size: 18, color: c.muted });
  if (assets.host) text(assets.host, CARD_WIDTH - PAD, 600, { weight: 500, size: 18, color: c.muted, align: "right" });
}
