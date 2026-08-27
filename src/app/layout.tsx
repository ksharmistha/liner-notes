import type { Metadata } from "next";
import { Instrument_Serif, Inter } from "next/font/google";
import Link from "next/link";

import { DatabaseStatus } from "@/components/DatabaseStatus";
import { ArtistSearch } from "@/components/ArtistSearch";
import "./globals.css";

const display = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-display",
  display: "swap",
});

const sans = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "Liner Notes — who played on what, with whom",
    template: "%s · Liner Notes",
  },
  description:
    "Explore recorded music as a graph of credits: who performed, produced and engineered together, and how any two artists connect.",
};

const NAV = [
  { href: "/path", label: "Connect two artists" },
  { href: "/scenes", label: "Scene bridges" },
  { href: "/about", label: "How it works" },
];

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${sans.variable}`}>
      <body className="min-h-dvh">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-amber focus:px-3 focus:py-2 focus:font-medium focus:text-ink"
        >
          Skip to content
        </a>

        <header className="sticky top-0 z-40 border-b border-ink-line bg-ink/85 backdrop-blur">
          <div className="mx-auto flex max-w-content flex-wrap items-center gap-x-6 gap-y-3 px-5 py-3">
            <Link href="/" className="group flex shrink-0 items-baseline gap-2">
              <span className="font-display text-2xl leading-none tracking-tight transition-colors group-hover:text-amber-soft">
                Liner Notes
              </span>
              <span className="label hidden sm:inline">follow the credits</span>
            </Link>

            <nav className="order-3 flex items-center gap-5 md:order-none" aria-label="Main">
              {NAV.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="text-sm text-paper-muted transition-colors hover:text-paper"
                >
                  {item.label}
                </Link>
              ))}
            </nav>

            <div className="ml-auto flex w-full items-center gap-3 md:w-auto">
              <div className="w-full md:w-72">
                <ArtistSearch compact placeholder="Search artists…" />
              </div>
              <DatabaseStatus />
            </div>
          </div>
        </header>

        <main id="main" className="mx-auto max-w-content px-5 py-10">
          {children}
        </main>

        <footer className="mx-auto max-w-content px-5 pb-12 pt-4 text-sm text-paper-faint">
          <div className="border-t border-ink-line pt-6">
            <p>
              Credit data from{" "}
              <a
                className="link-quiet"
                href="https://musicbrainz.org"
                target="_blank"
                rel="noreferrer"
              >
                MusicBrainz
              </a>
              , stored as a graph in{" "}
              <a
                className="link-quiet"
                href="https://console.cognodb.com"
                target="_blank"
                rel="noreferrer"
              >
                CognoDB
              </a>
              . A crawled subset, not the full database — see{" "}
              <Link className="link-quiet" href="/about">
                how it works
              </Link>
              .
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
