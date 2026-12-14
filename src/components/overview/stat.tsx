/** One cell of the hero's facts: the figure above its label; `note` explains it on hover. */
export function Stat({ value, label, note }: { value: React.ReactNode; label: string; note: string }) {
  return (
    <div className="flex flex-col gap-0.5 bg-card px-4 py-3 max-sm:px-3" title={note}>
      <dt className="order-2 text-[13px] text-muted-foreground max-sm:text-xs">{label}</dt>
      <dd className="order-1 text-2xl font-semibold tabular-nums max-sm:text-xl">{value}</dd>
    </div>
  );
}
