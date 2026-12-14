"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTheme } from "next-themes";
import { toast } from "sonner";

import { cardFont, drawShareCard, loadImage, sameOriginLogo, type CardTheme } from "@/components/portfolio/share-canvas";
import { Segmented } from "@/components/scanner/segmented";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { CARD_HEIGHT, CARD_PIXEL_RATIO, CARD_WIDTH, DEFAULT_SHARE_TOGGLES, shareCaption, shareCard, xIntentUrl, type ShareSubject, type ShareToggles } from "@/lib/share-card";

const THEMES = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

const noSubscribe = () => () => {};
/** Copying an image needs the async clipboard with ClipboardItem (not every browser has it). */
const canCopyImage = () => typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function";

const pngOf = (canvas: HTMLCanvasElement) => {
  const { promise, resolve, reject } = Promise.withResolvers<Blob>();
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The image couldn't be made."))), "image/png");
  return promise;
};

/** Share PnL: a live preview of the earnings card, what it shows, and ways to share it. Mount it per share (keyed), open. */
export function ShareDialog({
  open,
  onOpenChange,
  subject,
  logoUrl,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  subject: ShareSubject;
  logoUrl: string | null;
}) {
  const { resolvedTheme } = useTheme();
  const [theme, setTheme] = useState<CardTheme>(resolvedTheme === "dark" ? "dark" : "light");
  const [toggles, setToggles] = useState<ShareToggles>(DEFAULT_SHARE_TOGGLES);
  const [drawn, setDrawn] = useState(false);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const host = useSyncExternalStore(noSubscribe, () => window.location.host, () => null);
  const copyImage = useSyncExternalStore(noSubscribe, canCopyImage, () => false);
  const card = shareCard(subject, toggles);
  const caption = shareCaption(subject, toggles, host);
  const fileName = `fundflow-pnl-${(subject.symbol ?? "portfolio").toLowerCase()}.png`;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [font, wordmark, coin] = await Promise.all([
        cardFont(),
        loadImage(theme === "dark" ? "/fundflow-logo-dark.png" : "/fundflow-logo-light.png"),
        logoUrl ? loadImage(sameOriginLogo(logoUrl)) : null,
      ]);
      if (cancelled || !canvas) return;
      drawShareCard(canvas, shareCard(subject, toggles), { theme, font, wordmark, coin, host });
      setDrawn(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [canvas, subject, toggles, theme, logoUrl, host]);

  const exportPng = async () => {
    if (!canvas) return;
    try {
      const url = URL.createObjectURL(await pngOf(canvas));
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      toast.success("Image saved", { description: fileName });
    } catch {
      toast.error("Couldn't save the image.");
    }
  };

  const copyPng = async () => {
    if (!canvas) return;
    try {
      // The blob as a promise keeps Safari's user-gesture check happy.
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngOf(canvas) })]);
      toast.success("Image copied");
    } catch {
      toast.error("Your browser didn't allow copying the image. Export it instead.");
    }
  };

  const copyCaption = async () => {
    try {
      await navigator.clipboard.writeText(caption);
      toast.success("Caption copied");
    } catch {
      toast.error("Your browser didn't allow copying. Select the caption and copy it.");
    }
  };

  const set = (key: keyof ShareToggles) => (on: boolean) => setToggles((t) => ({ ...t, [key]: on }));
  const options: { key: keyof ShareToggles; label: string; hidden?: boolean }[] = [
    { key: "pnl", label: "Dollar earnings" },
    { key: "capital", label: "Capital deployed" },
    { key: "held", label: "Time held" },
    { key: "leverage", label: "Leverage", hidden: subject.leverage === null },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto duration-200 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Share PnL</DialogTitle>
          <DialogDescription>
            {subject.symbol ? `Your ${subject.symbol} position` : "Your portfolio"}, from FundFlow&apos;s records and Phoenix. The card never shows your wallet.
          </DialogDescription>
        </DialogHeader>
        <canvas
          ref={setCanvas}
          width={CARD_WIDTH * CARD_PIXEL_RATIO}
          height={CARD_HEIGHT * CARD_PIXEL_RATIO}
          role="img"
          aria-label={`Preview: ${card.title}, ${card.status}. ${card.label} ${card.headline}${card.subline ? `, ${card.subline}` : ""}. ${card.stats.map((s) => `${s.label} ${s.value}`).join(", ")}`}
          className="aspect-[1200/630] h-auto w-full rounded-md border"
        />
        <div className="grid gap-4 sm:grid-cols-[1fr_1fr]">
          <fieldset className="flex flex-col">
            <legend className="mb-1 text-[13px] text-muted-foreground">Show on the card</legend>
            {options
              .filter((o) => !o.hidden)
              .map((o) => (
                <label key={o.key} className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm">
                  {o.label}
                  <Switch checked={toggles[o.key]} onCheckedChange={set(o.key)} />
                </label>
              ))}
            <div className="flex min-h-11 items-center justify-between gap-3 text-sm">
              <span>Theme</span>
              <Segmented label="Card theme" value={theme} options={THEMES} onChange={setTheme} itemClassName="max-sm:min-h-11" />
            </div>
          </fieldset>
          <div className="flex flex-col gap-2">
            <p className="rounded-md border bg-muted/40 p-3 text-[13px] text-pretty">{caption}</p>
            <div className="grid grid-cols-2 gap-2">
              <Button className="h-11" disabled={!drawn} onClick={exportPng}>
                Export PNG
              </Button>
              {copyImage && (
                <Button variant="outline" className="h-11" disabled={!drawn} onClick={copyPng}>
                  Copy image
                </Button>
              )}
              <Button variant="outline" className="h-11" onClick={copyCaption}>
                Copy caption
              </Button>
              <Button variant="outline" className="h-11" render={<a href={xIntentUrl(caption)} target="_blank" rel="noopener noreferrer" />} nativeButton={false}>
                Share on X<span className="sr-only"> (opens in a new tab)</span>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground text-pretty">
              X doesn&apos;t attach the image for you: {copyImage ? "copy or export it" : "export it (this browser can't copy images)"} first, then add it to your post.
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
