import type { Metadata } from "next";
import { Poppins } from "next/font/google";
import "./globals.css";

const poppins = Poppins({
  variable: "--font-poppins",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
});

export const metadata: Metadata = {
  title: "SCAN | Scam Checking and Awareness Navigator",
  description:
    "SCAN is a free, AI-powered phishing detector that identifies potential scams in messages and links within seconds.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${poppins.variable} h-full antialiased`}>
      <body suppressHydrationWarning className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}