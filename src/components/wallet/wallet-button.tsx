"use client";

import { useEffect, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { Copy, LogOut } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { CoinGeckoCredit } from "@/components/coingecko-credit";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatTokenAmount, formatTokenAmountShort, formatUsd, valueUsd } from "@/lib/math";
import { connectAction, isIos, PHANTOM_DOWNLOAD_URL, shortAddress, walletBrowseLinks } from "@/lib/wallet";

import { useWalletBalances, type WalletBalances } from "./use-wallet-balances";

/** USD prices from CoinGecko; null when unavailable. */
export type WalletPrices = { sol: number | null; usdc: number | null } | null;

const SOL_DECIMALS_SHOWN = 4;
const USDC_DECIMALS_SHOWN = 2;

function balanceLine(balances: WalletBalances): string {
  if (balances.status === "loading") return "Loading balances…";
  if (balances.status === "error") return "Balances unavailable";
  return `${formatTokenAmountShort(balances.sol)} SOL · ${formatTokenAmountShort(balances.usdc)} USDC`;
}

/** None of the wallets FundFlow lists is in this browser: point to Phantom's download page. */
function InstallPhantomDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="gap-4 p-5 sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>No Solana wallet found</DialogTitle>
          <DialogDescription>
            FundFlow works with Phantom, Solflare and Backpack. Install one, then reload this page to connect.
          </DialogDescription>
        </DialogHeader>
        <a
          href={PHANTOM_DOWNLOAD_URL}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(buttonVariants(), "h-11 w-full")}
        >
          Install Phantom<span className="sr-only"> (opens in a new tab)</span>
        </a>
        <DialogFooter className="-mx-5 -mb-5 p-4">
          <DialogClose render={<Button variant="outline" className="h-11" />}>Not now</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** iOS Safari can't reach wallet apps: offer to open this page in a wallet's own browser. */
function OpenInWalletDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const links = open ? walletBrowseLinks(window.location.href, window.location.origin) : [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="gap-4 p-5 sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Open FundFlow in your wallet</DialogTitle>
          <DialogDescription>
            Safari on iPhone and iPad can&apos;t reach Solana wallets. Open this page in your wallet app&apos;s browser
            to connect.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {links.map((l) => (
            <a key={l.name} href={l.href} className={cn(buttonVariants(), "h-11 w-full")}>
              Open in {l.name}
            </a>
          ))}
        </div>
        <DialogFooter className="-mx-5 -mb-5 p-4">
          <DialogClose render={<Button variant="outline" className="h-11" />}>Not now</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConnectedWallet({ address, walletName, prices }: { address: string; walletName: string; prices: WalletPrices }) {
  const { publicKey, disconnect } = useWallet();
  const balances = useWalletBalances(publicKey);
  const short = shortAddress(address);
  const line = balanceLine(balances);
  const solUsd = balances.status === "ready" && prices?.sol != null ? valueUsd(balances.sol, prices.sol) : null;
  const usdcUsd = balances.status === "ready" && prices?.usdc != null ? valueUsd(balances.usdc, prices.usdc) : null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      toast.success("Address copied");
    } catch {
      toast.error("Couldn't copy the address");
    }
  };

  return (
    <Popover>
      <PopoverTrigger
        className={cn(
          buttonVariants({ variant: "outline" }),
          "h-auto min-h-9 flex-none flex-col items-start gap-0 py-1 leading-tight max-sm:min-h-11 max-sm:justify-center"
        )}
      >
        <span className="sr-only">Wallet </span>
        <span className="font-mono text-[13px] font-medium">{short}</span>
        <span className="max-w-52 truncate text-[11px] font-normal text-muted-foreground max-sm:hidden">{line}</span>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Your wallet" className="w-72 max-w-[calc(100vw-2rem)] gap-3 p-4">
        <div>
          <p className="text-xs text-muted-foreground">Connected with {walletName}</p>
          <p className="font-mono text-[13px] break-all">{address}</p>
        </div>
        {balances.status === "ready" ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">SOL</dt>
            <dd className="text-right font-mono break-all">
              {formatTokenAmount(balances.sol, SOL_DECIMALS_SHOWN)}
              {solUsd !== null && <span className="block text-xs text-muted-foreground">≈ {formatUsd(solUsd)}</span>}
            </dd>
            <dt className="text-muted-foreground">USDC</dt>
            <dd className="text-right font-mono break-all">
              {formatTokenAmount(balances.usdc, USDC_DECIMALS_SHOWN)}
              {usdcUsd !== null && <span className="block text-xs text-muted-foreground">≈ {formatUsd(usdcUsd)}</span>}
            </dd>
            {solUsd !== null && usdcUsd !== null && (
              <>
                <dt className="border-t pt-1.5 font-medium">Total</dt>
                <dd className="border-t pt-1.5 text-right font-mono font-semibold break-all">≈ {formatUsd(solUsd + usdcUsd)}</dd>
              </>
            )}
          </dl>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {line}
          </p>
        )}
        {balances.status === "ready" && (solUsd !== null || usdcUsd !== null) && <CoinGeckoCredit>Dollar values via</CoinGeckoCredit>}
        <div className="flex flex-col gap-2">
          <Button variant="outline" className="max-sm:h-11" onClick={copy}>
            <Copy aria-hidden="true" />
            Copy address
          </Button>
          <Button variant="outline" className="max-sm:h-11" onClick={() => void disconnect()}>
            <LogOut aria-hidden="true" />
            Disconnect
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          FundFlow only reads your public address. Every signature happens in your wallet.
        </p>
      </PopoverContent>
    </Popover>
  );
}

/** "Connect wallet" in the header; once connected, the short address and SOL and USDC balances. */
export function WalletButton({ prices }: { prices: WalletPrices }) {
  const { publicKey, wallet, wallets, connecting } = useWallet();
  const { visible, setVisible } = useWalletModal();
  const [help, setHelp] = useState<"open-in-wallet" | "install-phantom" | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasVisible = useRef(false);

  // Give focus back to the button when the wallet list closes without connecting.
  useEffect(() => {
    if (wasVisible.current && !visible) buttonRef.current?.focus();
    wasVisible.current = visible;
  }, [visible]);

  if (publicKey && wallet) {
    return <ConnectedWallet address={publicKey.toBase58()} walletName={wallet.adapter.name} prices={prices} />;
  }

  const open = () => {
    const action = connectAction(
      wallets.map((w) => ({ name: w.adapter.name, readyState: w.readyState })),
      isIos({ userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints })
    );
    if (action === "modal") setVisible(true);
    else setHelp(action);
  };
  const setHelpOpen = (kind: "open-in-wallet" | "install-phantom") => (isOpen: boolean) => setHelp(isOpen ? kind : null);

  return (
    <>
      <Button ref={buttonRef} className="max-sm:flex-none" onClick={open} disabled={connecting}>
        {connecting ? (
          "Connecting…"
        ) : (
          <span>
            Connect<span className="max-sm:sr-only"> wallet</span>
          </span>
        )}
      </Button>
      <OpenInWalletDialog open={help === "open-in-wallet"} onOpenChange={setHelpOpen("open-in-wallet")} />
      <InstallPhantomDialog open={help === "install-phantom"} onOpenChange={setHelpOpen("install-phantom")} />
    </>
  );
}
