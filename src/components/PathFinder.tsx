"use client";

import { useEffect, useRef, useState } from "react";

import { ArtistSearch } from "./ArtistSearch";
import { PathChain } from "./PathChain";
import { Card, EmptyState, ErrorState } from "./ui";
import { DEFAULT_PATH_DEPTH, PATH_DEPTHS } from "@/cypher/queries";
import { degreeLabel } from "@/lib/credit-phrases";
import type { Artist, CollaborationPath } from "@/lib/types";

type Result =
  | { status: "idle" }
  | { status: "searching" }
  | { status: "found"; path: CollaborationPath }
  | { status: "none" }
  | { status: "error"; message: string; hint?: string };

/**
 * The two-artist path finder.
 *
 * Every state this can be in gets its own treatment: nothing chosen yet, a
 * search in flight, a path found, no path within the depth limit, and a failed
 * request. "No path found" in particular is a real answer here — the dataset is
 * a crawled slice of MusicBrainz, so plenty of pairs genuinely do not connect
 * inside it — and it deserves an explanation rather than an error.
 */
export function PathFinder({
  initialFrom,
  initialTo,
}: {
  initialFrom?: Artist | null;
  initialTo?: Artist | null;
}) {
  const [from, setFrom] = useState<Artist | null>(initialFrom ?? null);
  const [to, setTo] = useState<Artist | null>(initialTo ?? null);
  // Seeded from the same constant the API validates against, so the value the
  // dropdown opens on is always one the server accepts.
  const [depth, setDepth] = useState<number>(DEFAULT_PATH_DEPTH);
  const [result, setResult] = useState<Result>({ status: "idle" });

  const ready = Boolean(from && to && from.mbid !== to.mbid);

  async function findPath() {
    if (!from || !to) return;
    setResult({ status: "searching" });
    try {
      const response = await fetch(
        `/api/path?from=${encodeURIComponent(from.mbid)}&to=${encodeURIComponent(to.mbid)}&depth=${depth}`,
      );
      const body = await response.json();
      if (!response.ok) {
        setResult({ status: "error", message: body.message ?? "Search failed.", hint: body.hint });
        return;
      }
      setResult(body.path ? { status: "found", path: body.path } : { status: "none" });
    } catch {
      setResult({
        status: "error",
        message: "Could not reach the application server.",
        hint: "Check your connection and try again.",
      });
    }
  }

  // A URL carrying both artists is a shareable link to a specific path, so it
  // traces on arrival rather than making the visitor press the button to see
  // the thing they followed the link for. Guarded by a ref so it happens once,
  // and never again after the visitor starts changing the selection.
  const autoTraced = useRef(false);
  useEffect(() => {
    if (autoTraced.current) return;
    if (!initialFrom || !initialTo || initialFrom.mbid === initialTo.mbid) return;
    autoTraced.current = true;
    void findPath();
    // findPath reads `from`/`to`, which are seeded from these on first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFrom, initialTo]);

  function swap() {
    setFrom(to);
    setTo(from);
    setResult({ status: "idle" });
  }

  return (
    <div className="space-y-8">
      <Card>
        <div className="grid items-end gap-4 md:grid-cols-[1fr_auto_1fr]">
          <Picker label="From" artist={from} onPick={setFrom} onClear={() => setFrom(null)} />

          <button
            type="button"
            onClick={swap}
            disabled={!from && !to}
            className="mb-1 h-9 rounded-lg border border-ink-line px-3 text-sm text-paper-muted transition-colors hover:border-amber/50 hover:text-paper disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Swap the two artists"
            title="Swap"
          >
            ⇄
          </button>

          <Picker label="To" artist={to} onPick={setTo} onClear={() => setTo(null)} />
        </div>

        <div className="mt-5 flex flex-wrap items-end justify-between gap-4 border-t border-ink-line pt-5">
          <div>
            <label className="label mb-1.5 block" htmlFor="depth">
              Search depth
            </label>
            <select
              id="depth"
              value={depth}
              onChange={(event) => setDepth(Number(event.target.value))}
              className="rounded-lg border border-ink-line bg-ink-raised px-3 py-1.5 text-sm text-paper"
            >
              {PATH_DEPTHS.map((value) => (
                <option key={value} value={value}>
                  up to {value} collaborations
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={findPath}
            disabled={!ready || result.status === "searching"}
            className="rounded-lg bg-amber px-5 py-2.5 font-medium text-ink transition-colors hover:bg-amber-soft disabled:cursor-not-allowed disabled:bg-ink-hover disabled:text-paper-faint"
          >
            {result.status === "searching" ? "Tracing…" : "Trace the credits"}
          </button>
        </div>

        {from && to && from.mbid === to.mbid ? (
          <p className="mt-3 text-sm text-amber-soft">Pick two different artists.</p>
        ) : null}
      </Card>

      {result.status === "searching" ? (
        <Card>
          <div className="space-y-3">
            {[0, 1, 2, 3, 4].map((row) => (
              <div key={row} className="skeleton h-6" style={{ width: `${70 - row * 8}%` }} />
            ))}
          </div>
        </Card>
      ) : null}

      {result.status === "found" ? (
        <Card>
          <p className="label">
            {degreeLabel(result.path.degrees)}
            {result.path.degrees > 1
              ? ` · via ${result.path.degrees - 1} ${result.path.degrees === 2 ? "person" : "people"}`
              : " · they have worked together directly"}
          </p>
          <h2 className="mt-2 font-display text-2xl">
            {from?.name} &rarr; {to?.name}
          </h2>
          <ShareLink from={from} to={to} depth={depth} />
          <div className="mt-6">
            <PathChain path={result.path} />
          </div>
        </Card>
      ) : null}

      {result.status === "none" ? (
        <EmptyState title="No path within that depth.">
          Try a larger search depth. If that still finds nothing, these two are simply
          not connected inside this crawled slice of MusicBrainz — which is a smaller
          world than the real one.
        </EmptyState>
      ) : null}

      {result.status === "error" ? (
        <ErrorState title={result.message} hint={result.hint} />
      ) : null}

      {result.status === "idle" ? (
        <EmptyState title="Choose two artists to see how they connect.">
          Every step is backed by a recording both people are actually credited on — the
          chain is derived from real credits, never guessed at.
        </EmptyState>
      ) : null}
    </div>
  );
}

/**
 * Shows the permalink for the path currently on screen.
 *
 * Rendered as a read-only field rather than a copy button because a clipboard
 * write needs a secure context and silently does nothing when the page is
 * served over plain HTTP — selecting visible text always works.
 */
function ShareLink({
  from,
  to,
  depth,
}: {
  from: Artist | null;
  to: Artist | null;
  depth: number;
}) {
  const [href, setHref] = useState<string | null>(null);

  useEffect(() => {
    if (!from || !to) return;
    setHref(
      `${window.location.origin}/path?from=${from.mbid}&to=${to.mbid}&depth=${depth}`,
    );
  }, [from, to, depth]);

  if (!href) return null;

  return (
    <p className="mt-3 flex items-center gap-2 text-xs text-paper-faint">
      <span className="label">Link to this path</span>
      <input
        readOnly
        value={href}
        onFocus={(event) => event.currentTarget.select()}
        className="min-w-0 flex-1 truncate rounded border border-ink-line bg-ink px-2 py-1 font-mono text-[0.7rem] text-paper-muted"
        aria-label="Permalink to this collaboration path"
      />
    </p>
  );
}

function Picker({
  label,
  artist,
  onPick,
  onClear,
}: {
  label: string;
  artist: Artist | null;
  onPick: (artist: Artist) => void;
  onClear: () => void;
}) {
  if (artist) {
    return (
      <div>
        <p className="label mb-1.5">{label}</p>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-amber/40 bg-amber/[0.06] px-3 py-2">
          <span className="truncate font-medium">{artist.name}</span>
          <button
            type="button"
            onClick={onClear}
            className="shrink-0 text-sm text-paper-faint transition-colors hover:text-paper"
            aria-label={`Clear ${label.toLowerCase()} artist`}
          >
            Change
          </button>
        </div>
      </div>
    );
  }

  return <ArtistSearch label={label} onSelect={onPick} placeholder="Search…" />;
}
