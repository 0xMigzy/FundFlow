/**
 * The one line naming FundFlow's data sources, under each page's heading. The
 * per-figure source lives in column-header tooltips and on Data & methodology;
 * CoinGecko's attribution with its logo is in the footer, once.
 */
export function DataSources({ className, sources = "CoinGecko · Jupiter · Phoenix" }: { className?: string; sources?: string }) {
  return <p className={className ?? "text-sm text-muted-foreground"}>Data: {sources}</p>;
}
