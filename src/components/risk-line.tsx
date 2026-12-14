import { TriangleAlert } from "lucide-react";
import { cn } from "cn";

/** The risk line shown on Earn, in the hedge dialog and on Portfolio; styled like How it works' risk note. */
export function RiskLine({ className }: { className?: string }) {
  return (
    <p className={cn("flex gap-2 text-sm text-muted-foreground", className)}>
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
      <span>
        <b className="font-semibold text-foreground">Price-neutral isn&apos;t risk-free.</b> Funding can turn negative, and venues or tokens
        can fail.
      </span>
    </p>
  );
}
