import { cn } from "cn"

/** Loading placeholder with the design's shimmer; static under reduced motion. */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn(
        "animate-skeleton rounded-md bg-[linear-gradient(90deg,var(--muted)_25%,color-mix(in_srgb,var(--muted)_35%,var(--card))_50%,var(--muted)_75%)] bg-size-[200%_100%]",
        className
      )}
      {...props}
    />
  )
}

export { Skeleton }
