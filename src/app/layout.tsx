import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";

import { HideOnOwnFooter } from "@/components/hide-on-own-footer";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WalletProviders } from "@/components/wallet/wallet-providers";
import "./globals.css";

// Same stacks as the design (Inter, system-ui, sans-serif / 'JetBrains Mono', monospace),
// so glyphs Inter's subset lacks, such as →, fall back to the same font.
const inter = Inter({
  variable: "--font-sans",
  subsets: ["latin"],
  fallback: ["system-ui", "sans-serif"],
  adjustFontFallback: false,
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  fallback: ["monospace"],
  adjustFontFallback: false,
});

export const metadata: Metadata = {
  title: {
    default: "FundFlow · Passive income on Solana, without betting on price",
    template: "%s · FundFlow",
  },
  description:
    "Passive income on Solana, without betting on price. Buy a coin on Jupiter and short it on Phoenix in one transaction, and collect the funding. CoinGecko checks every opportunity.",
};

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#141922" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${inter.variable} ${jetbrainsMono.variable} antialiased`}
    >
      <body className="min-h-dvh">
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          <TooltipProvider>
            <WalletProviders>
              <a
                href="#main"
                className="absolute -top-12 left-4 z-50 rounded-md border border-input bg-card px-3.5 py-2.5 text-foreground focus:top-3"
              >
                Skip to content
              </a>
              <SiteHeader />
              <main
                id="main"
                tabIndex={-1}
                className="mx-auto flex max-w-[1328px] flex-col gap-6 px-6 pt-7 pb-10 outline-none max-sm:gap-5 max-sm:px-4 max-sm:pt-5 max-sm:pb-[calc(100px+env(safe-area-inset-bottom))]"
              >
                {children}
                <HideOnOwnFooter>
                  <SiteFooter />
                </HideOnOwnFooter>
              </main>
              <Toaster />
            </WalletProviders>
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
