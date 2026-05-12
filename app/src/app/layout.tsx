import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { CsolWalletProvider } from "@/components/wallet-provider";
import { ThemeProvider } from "@/components/theme-provider";
import { Header } from "@/components/header";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "cSOL · Activity-Backed SOL",
  description:
    "Yield-bearing SOL for Solana — base staking + application revenue. NAV-based, non-rebasing.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <ThemeProvider>
          <CsolWalletProvider>
            <Header />
            <main className="flex-1 flex flex-col">{children}</main>
          </CsolWalletProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
