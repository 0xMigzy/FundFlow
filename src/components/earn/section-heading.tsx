import { Badge } from "@/components/ui/badge";

/** An Earn section's title, pills and one-line explanation. */
export function SectionHeading({ id, title, pills, text, children }: { id: string; title: string; pills: string[]; text: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={id} className="text-xl font-semibold">
          {title}
        </h2>
        {pills.map((p) => (
          <Badge key={p} variant="secondary" className="text-[13px]">
            {p}
          </Badge>
        ))}
      </div>
      <p className="max-w-[880px] text-pretty text-muted-foreground">{text}</p>
      {children}
    </div>
  );
}
