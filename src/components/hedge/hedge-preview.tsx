"use client";

import type { Plan } from "@/components/hedge/hedge-plan";
import { leverageTone } from "@/components/hedge/hedge-choices";
import { Leg, Row, Sub } from "@/components/hedge/two-step-dialog";
import { failedChecks, hedgeChecks, NO_CHECK_INPUTS } from "@/lib/hedge-checks";
import type { Liquidation, OpenShortQuote, OpenSpotQuote } from "@/lib/hedge";
import type { CloseSpotQuote } from "@/lib/hedge-close";
import { formatLeverage, formatPercent, formatTokenAmount, formatUnits, formatUsd, MAX_HEDGE_LEVERAGE, sumTokenUnits, valueUsd } from "@/lib/math";
import type { SpotRow } from "@/lib/scanner-model";

const USDC_DECIMALS = 6;
const SOL_DECIMALS = 9;
const TOKEN_DECIMALS_SHOWN = 6;

const usdc = (units: string) => formatUsd(sumTokenUnits([units], USDC_DECIMALS));
const sol = (lamports: number) => `${formatUnits(BigInt(lamports), SOL_DECIMALS)} SOL`;

/** What must be read (and at 3× or on a review row, ticked) before the wallet opens. */
export function Confirmations({
  leverage,
  liquidation,
  liquidationAck,
  onLiquidationAck,
  review,
  reviewAck,
  onReviewAck,
}: {
  leverage: number;
  liquidation: Liquidation;
  liquidationAck: boolean;
  onLiquidationAck: (v: boolean) => void;
  review: string[];
  reviewAck: boolean;
  onReviewAck: (v: boolean) => void;
}) {
  const atMax = leverage >= MAX_HEDGE_LEVERAGE;
  if (!atMax && review.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {atMax && (
        <div role="note" className="flex flex-col gap-2 text-pretty">
          <p className="text-destructive">
            At {formatLeverage(leverage)} a rise of about {liquidation === null ? "a few percent" : formatPercent(liquidation.rise, { decimals: 0 })} liquidates
            your short. Watch it in Portfolio.
          </p>
          <Tick checked={liquidationAck} onChange={onLiquidationAck}>
            I understand
          </Tick>
        </div>
      )}
      {review.length > 0 && (
        <div role="note" className="flex flex-col gap-2 text-pretty">
          <b className="font-semibold">This market needs a closer look.</b>
          <ul className="list-disc pl-5">
            {review.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <Tick checked={reviewAck} onChange={onReviewAck}>
            I&apos;ve read why this market needs a closer look
          </Tick>
        </div>
      )}
    </div>
  );
}

function Tick({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2.5 font-medium text-foreground">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-5 accent-primary" />
      {children}
    </label>
  );
}

function LiquidationLine({ leverage, liquidation }: { leverage: number; liquidation: Liquidation }) {
  return (
    <span className={leverageTone(leverage)}>
      {formatLeverage(leverage)} leverage. Liquidation at{" "}
      {liquidation === null ? "an unknown price" : `${formatUsd(liquidation.priceUsd)}, a ${formatPercent(liquidation.rise, { decimals: 0 })} price rise away`}.
    </span>
  );
}

/** Step 1's live quote, with what step 2 will do once it lands, and warnings against the live mark. */
export function OpenSpotPreview({
  row,
  p,
  quote,
  children,
}: {
  row: SpotRow;
  p: Plan;
  quote: OpenSpotQuote;
  children: React.ReactNode;
}) {
  const symbol = row.asset.symbol;
  const tokens = sumTokenUnits([quote.tokensOutUnits], quote.decimals);
  const minTokens = sumTokenUnits([quote.minTokensOutUnits], quote.decimals);
  const deposit = BigInt(quote.plannedDepositUnits);
  // The CoinGecko checks for this amount, against the live Phoenix mark.
  const warnings = failedChecks(
    hedgeChecks({
      ...(row.checkInputs ?? NO_CHECK_INPUTS),
      markUsd: quote.markPriceUsd,
      apr: row.apr,
      hourlyRate: row.hourlyRate,
      amountUsd: p.amountUsd,
      tokenised: row.asset.kind === "rwa",
    })
  ).map((f) => f.reason);

  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5">
        <Leg term="Step 1: buy on Jupiter">
          ≈ {formatTokenAmount(tokens, TOKEN_DECIMALS_SHOWN)} {symbol} for {usdc(quote.usdcInUnits)} USDC
          <Sub>
            At least {formatTokenAmount(minTokens, TOKEN_DECIMALS_SHOWN)} {symbol}, or nothing happens.{" "}
            {quote.route === "direct" ? "Straight from USDC to the token." : "Through more than one pool."}
          </Sub>
        </Leg>
        <Leg term="Step 2: short on Phoenix">
          The {symbol} you receive, ≈ {formatUsd(valueUsd(tokens, quote.markPriceUsd))} at {formatUsd(quote.markPriceUsd)}
          <Sub>
            {deposit > BigInt(0) ? `${usdc(quote.plannedDepositUnits)} USDC deposited as margin. ` : "Your Phoenix margin already covers it. "}
            <LiquidationLine leverage={quote.leverage} liquidation={quote.liquidation} /> Built with fresh prices once step 1 lands.
          </Sub>
        </Leg>
      </dl>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="You spend">
          {formatUsd(sumTokenUnits([quote.usdcInUnits], USDC_DECIMALS) + sumTokenUnits([quote.plannedDepositUnits], USDC_DECIMALS))} USDC
        </Row>
        <Row term="Network fee, step 1">{sol(quote.networkFeeLamports)}</Row>
      </dl>

      {warnings.length > 0 && (
        <div role="note" className="text-pretty">
          <b className="font-semibold">Check before you sign.</b>
          <ul className="mt-1 list-disc pl-5">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {row.flags.includes("marketClosed") && (
        <p role="note" className="text-pretty">
          <b className="font-semibold">US market closed.</b> {symbol}&apos;s price can jump when trading opens, and the token and the perp can drift apart until then.
        </p>
      )}

      {children}

      <p className="text-[13px] text-muted-foreground">Each step is simulated before your wallet opens.</p>
    </div>
  );
}

/** The short still to open, from Portfolio: the token already bought, its margin and liquidation. */
export function OpenShortPreview({ symbol, quote, children }: { symbol: string; quote: OpenShortQuote; children?: React.ReactNode }) {
  const deposit = BigInt(quote.depositUnits);
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5">
        <Leg term="Short on Phoenix">
          {quote.baseUnits} {symbol} ≈ {formatUsd(valueUsd(Number(quote.baseUnits), quote.markPriceUsd))} at {formatUsd(quote.markPriceUsd)}
          <Sub>
            The {symbol} you hold, rounded down to Phoenix&apos;s lots. Fills completely at {formatUsd(quote.priceLimitUsd)} or better, or nothing
            happens.
          </Sub>
        </Leg>
        <Leg term="Margin on Phoenix">
          {deposit > BigInt(0) ? `${usdc(quote.depositUnits)} USDC deposited` : "Your Phoenix margin already covers it"}
          <Sub>
            <LiquidationLine leverage={quote.leverage} liquidation={quote.liquidation} />
          </Sub>
        </Leg>
      </dl>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="Network fee">{sol(quote.networkFeeLamports)}</Row>
      </dl>
      {children}
    </div>
  );
}

/** The sale on Jupiter: the token still held, for USDC. */
export function SellPreview({ symbol, quote }: { symbol: string; quote: CloseSpotQuote }) {
  const tokens = sumTokenUnits([quote.tokensInUnits], quote.decimals);
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2.5">
        <Leg term="Sell on Jupiter">
          {formatTokenAmount(tokens, TOKEN_DECIMALS_SHOWN)} {symbol} for ≈ {usdc(quote.usdcOutUnits)} USDC
          <Sub>
            At least {usdc(quote.minUsdcOutUnits)}, or nothing happens. {quote.route === "direct" ? "Straight to USDC." : "Through more than one pool."}
          </Sub>
        </Leg>
      </dl>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Row term="Network fee">{sol(quote.networkFeeLamports)}</Row>
      </dl>
    </div>
  );
}
