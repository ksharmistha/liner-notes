/**
 * Small presentational primitives, shared so that spacing, borders and empty
 * states stay consistent between pages instead of being re-invented per view.
 */

import Link from "next/link";
import type { ReactNode } from "react";

import type { Artist } from "@/lib/types";

export function Card({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <section className={`card p-5 sm:p-6 ${className}`}>{children}</section>;
}

export function SectionHeading({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-4 flex items-start justify-between gap-4">
      <div>
        <h2 className="font-display text-xl leading-tight">{title}</h2>
        {hint ? <p className="mt-1 max-w-prose text-sm text-paper-muted">{hint}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full border border-ink-line px-2.5 py-0.5 text-xs text-paper-muted">
      {children}
    </span>
  );
}

export function Stat({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div>
      <div className="font-display text-3xl leading-none text-paper">{value}</div>
      <div className="label mt-1.5">{label}</div>
    </div>
  );
}

/**
 * The empty state carries a suggestion, not just an apology — an empty result
 * in this app usually means "the crawl does not reach that far", which is worth
 * saying out loud.
 */
export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-ink-line px-5 py-8 text-center">
      <p className="text-paper-muted">{title}</p>
      {children ? <div className="mt-2 text-sm text-paper-faint">{children}</div> : null}
    </div>
  );
}

export function ErrorState({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-amber-dim/70 bg-amber/[0.06] px-5 py-4"
    >
      <p className="font-medium text-amber-soft">{title}</p>
      {hint ? <p className="mt-1 text-sm text-paper-muted">{hint}</p> : null}
      {children ? <div className="mt-3">{children}</div> : null}
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden />;
}

/** Formats "Person · US · active 1996–" style metadata without empty separators. */
export function artistMeta(artist: Artist): string {
  const parts: string[] = [];
  if (artist.disambiguation) parts.push(artist.disambiguation);
  else if (artist.type) parts.push(artist.type);
  if (artist.country) parts.push(artist.country);
  if (artist.beginYear) {
    parts.push(artist.endYear ? `${artist.beginYear}–${artist.endYear}` : `since ${artist.beginYear}`);
  }
  return parts.join(" · ");
}

export function ArtistLink({
  artist,
  className = "",
}: {
  artist: Pick<Artist, "mbid" | "name">;
  className?: string;
}) {
  return (
    <Link
      href={`/artist/${artist.mbid}`}
      className={`font-medium text-paper transition-colors hover:text-amber-soft ${className}`}
    >
      {artist.name}
    </Link>
  );
}
