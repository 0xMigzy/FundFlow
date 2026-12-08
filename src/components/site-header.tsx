import Image from "next/image";
import Link from "next/link";

import { LiveDot } from "@/components/live-dot";
import { MainNav, VenuesLink } from "@/components/site-nav";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";

/** Pre-formatted figures from src/lib/math.ts; null until the scanner has real data. */
type DataSnapshot = { venuesLive: string; updatedAgo: string };

function DataStatus({ snapshot }: { snapshot: DataSnapshot | null }) {
  return (
    <p className="flex items-center gap-2 text-[13px] text-muted-foreground max-sm:hidden">
      <LiveDot live={snapshot !== null} />
      <span>
        <span className="sr-only">Data status: </span>
        <b className="font-medium text-foreground">{snapshot?.venuesLive ?? "—"}</b> venues
        live · updated {snapshot ? `${snapshot.updatedAgo} ago` : "—"}
      </span>
    </p>
  );
}

export function SiteHeader() {
  return (
    <header className="border-b bg-card">
      <div className="mx-auto flex max-w-[1328px] flex-wrap items-center gap-x-4 gap-y-3 px-6 py-3 max-sm:flex-nowrap max-sm:gap-2 max-sm:px-4 max-sm:py-2.5">
        <Link
          href="/"
          className="flex min-w-0 items-center max-sm:min-h-11 max-sm:flex-[0_1_auto]"
        >
          <Image
            src="/fundflow-logo-light.png"
            alt="FundFlow"
            width={182}
            height={22}
            priority
            className="h-[22px] w-auto dark:hidden max-sm:h-auto max-sm:max-h-5 max-sm:max-w-full"
          />
          <Image
            src="/fundflow-logo-dark.png"
            alt="FundFlow"
            width={182}
            height={22}
            priority
            className="hidden h-[22px] w-auto dark:block max-sm:h-auto max-sm:max-h-5 max-sm:max-w-full"
          />
        </Link>
        <MainNav />
        <div className="flex-1" />
        <DataStatus snapshot={null} />
        <VenuesLink />
        <ThemeToggle />
        <Button className="max-sm:flex-none">
          <span>
            Connect<span className="max-sm:sr-only"> wallet</span>
          </span>
        </Button>
      </div>
    </header>
  );
}
