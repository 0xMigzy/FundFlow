import Image from "next/image";
import { cn } from "cn";

/**
 * A coin or venue logo from the CoinGecko API. Served as is: CoinGecko already
 * sends small images, so they skip Vercel's image optimisation quota.
 */
export function RemoteLogo({ src, size, className }: { src: string; size: number; className?: string }) {
  return (
    <Image
      src={src}
      alt=""
      width={size}
      height={size}
      unoptimized
      className={cn("shrink-0 rounded-full", className)}
    />
  );
}
