import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WalletProviders } from "@/components/wallet/wallet-providers";
import "./globals.css";

// Same stacks as the design (Inter, system-ui, sans-serif / 'JetBrains Mono',
// monospace), so glyphs Inter's subset lacks, such as →, fall back to the same
// font. Figures (`tabular-nums`) are set in JetBrains Mono.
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
    default: "FundFlow · Capture funding. Hedge your exposure.",
    template: "%s · FundFlow",
  },
  description:
    "Discover funding opportunities, open price-neutral hedges and track your earnings — all in one place. Built on Solana.",
};

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f1f4f6" },
    { media: "(prefers-color-scheme: dark)", color: "#090b10" },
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
      <body className="flex min-h-dvh flex-col max-sm:pb-[calc(64px+env(safe-area-inset-bottom))]">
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
                className="mx-auto flex w-full max-w-[1248px] flex-1 flex-col gap-6 px-6 pt-7 pb-10 outline-none max-sm:gap-5 max-sm:px-4 max-sm:pt-5 max-sm:pb-8"
              >
                {children}
              </main>
              <SiteFooter />
              <Toaster />
            </WalletProviders>
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
