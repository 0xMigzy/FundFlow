"use client";

import { useState } from "react";
import { cn } from "cn";

import { VENUE_TYPE_LABEL, type VenueType } from "@/lib/venues";

/** The letter a venue's icon falls back to: its first letter or digit, upper case. */
export function venueInitial(name: string): string {
  return (/[a-z0-9]/i.exec(name)?.[0] ?? "?").toUpperCase();
}

/**
 * A venue's CoinGecko logo as a small round icon (20px on phones, 16px from
 * sm up), loaded lazily, alt text the venue's name. If there's no logo or it
 * fails to load, the venue's first letter in a neutral circle. `besideName`:
 * the name is printed next to it, so screen readers skip the icon rather than
 * read the name twice.
 */
export function VenueIcon({
  name,
  logo,
  besideName = true,
  className,
}: {
  name: string;
  logo: string | null;
  besideName?: boolean;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const size = "size-5 shrink-0 rounded-full sm:size-4";
  const hidden = besideName ? { "aria-hidden": true as const } : {};
  if (!logo || failed) {
    return (
      <span
        {...(besideName ? hidden : { role: "img", "aria-label": name })}
        className={cn(size, "inline-flex items-center justify-center bg-muted text-[11px] font-semibold text-muted-foreground sm:text-[9px]", className)}
      >
        <span aria-hidden="true">{venueInitial(name)}</span>
      </span>
    );
  }
  return (
    // CoinGecko's logos are already small; they skip Next's image optimiser like RemoteLogo.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={logo}
      alt={name}
      {...hidden}
      width={20}
      height={20}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      // A faint ring: some CoinGecko logos are white JPGs that would vanish on a white surface.
      className={cn(size, "object-cover ring-1 ring-border", className)}
    />
  );
}

/** "Solana", "CEX" or "DEX" next to a venue's name. */
export function VenueTypeBadge({ type }: { type: VenueType }) {
  return (
    <span className="inline-flex h-[18px] items-center rounded-[5px] border px-1 text-[11px] leading-none font-medium text-muted-foreground">
      {VENUE_TYPE_LABEL[type]}
    </span>
  );
}
