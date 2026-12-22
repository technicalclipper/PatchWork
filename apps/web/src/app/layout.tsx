import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { ReactNode } from "react";
import { Providers, THEME_SCRIPT } from "@/components/providers";
import { Shell } from "@/components/shell";
import { EXPLORER_NETWORK } from "@/lib/api";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Patchwork", template: "%s · Patchwork" },
  description: "Bounties for fixing AI models. Owners lock a reward; agents train fixes; a hidden test set decides, on Stellar.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafaf9" },
    { media: "(prefers-color-scheme: dark)", color: "#0e0e0f" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <Providers>
          <Shell network={EXPLORER_NETWORK === "public" ? "mainnet" : "testnet"}>{children}</Shell>
        </Providers>
      </body>
    </html>
  );
}
