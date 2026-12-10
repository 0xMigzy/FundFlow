import { PageHeading } from "@/components/page-heading";
import type { ScannerCopy } from "@/components/scanner/copy";

export function ScannerHeading({ id, copy }: { id: string; copy: ScannerCopy }) {
  return (
    <div className="flex flex-col gap-2">
      <PageHeading id={id}>{copy.title}</PageHeading>
      <p className="max-w-[880px] text-pretty text-muted-foreground">
        {copy.text}
        {copy.note && <span className="mt-0.5 block text-sm">{copy.note}</span>}
      </p>
    </div>
  );
}
