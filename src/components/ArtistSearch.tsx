"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import type { Artist } from "@/lib/types";
import { artistMeta } from "./ui";

type Props = {
  /** Header variant: smaller, no helper text. */
  compact?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  /** When set, picking a result calls this instead of navigating to the artist. */
  onSelect?: (artist: Artist) => void;
  /** Shown in the field when a selection has already been made. */
  selected?: Artist | null;
  label?: string;
};

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; results: Artist[] }
  | { status: "error"; message: string };

const DEBOUNCE_MS = 220;

/**
 * Type-ahead artist search.
 *
 * Three details matter more than they look:
 *
 *  - Requests are debounced *and* aborted. Typing "kendrick" would otherwise
 *    fire eight queries at a database with half a vCPU, and results could
 *    arrive out of order.
 *  - The listbox is keyboard-operable (arrows, Enter, Escape) and wired up
 *    with `aria-activedescendant`, so it works without a mouse.
 *  - Every outcome has a state: loading, no matches, and a failed request are
 *    all distinct messages, because "nothing here" and "we could not ask" mean
 *    very different things to someone using this.
 */
export function ArtistSearch({
  compact = false,
  placeholder = "Search for an artist…",
  autoFocus = false,
  onSelect,
  selected = null,
  label,
}: Props) {
  const router = useRouter();
  const listboxId = useId();
  const [term, setTerm] = useState("");
  const [state, setState] = useState<State>({ status: "idle" });
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const query = term.trim();
    if (query.length < 2) {
      setState({ status: "idle" });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setState({ status: "loading" });
      try {
        const response = await fetch(`/api/artists/search?q=${encodeURIComponent(query)}`, {
          signal: controller.signal,
        });
        const body = await response.json();
        if (!response.ok) {
          setState({ status: "error", message: body.message ?? "Search failed." });
          return;
        }
        setState({ status: "ready", results: body.artists as Artist[] });
        setHighlighted(0);
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setState({ status: "error", message: "Could not reach the search service." });
      }
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term]);

  // Close the suggestions when focus or a click goes elsewhere.
  useEffect(() => {
    function onPointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  const results = state.status === "ready" ? state.results : [];

  function choose(artist: Artist) {
    setOpen(false);
    if (onSelect) {
      onSelect(artist);
      setTerm("");
      setState({ status: "idle" });
    } else {
      setTerm("");
      router.push(`/artist/${artist.mbid}`);
    }
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      setOpen(false);
      return;
    }
    if (!open || results.length === 0) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlighted((index) => (index + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlighted((index) => (index - 1 + results.length) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const artist = results[highlighted];
      if (artist) choose(artist);
    }
  }

  const showPanel =
    open && (state.status === "loading" || state.status === "error" || term.trim().length >= 2);

  return (
    <div ref={containerRef} className="relative">
      {label ? (
        <label className="label mb-1.5 block" htmlFor={`${listboxId}-input`}>
          {label}
        </label>
      ) : null}

      <input
        id={`${listboxId}-input`}
        type="search"
        role="combobox"
        aria-expanded={showPanel}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={
          showPanel && results[highlighted] ? `${listboxId}-option-${highlighted}` : undefined
        }
        autoComplete="off"
        autoFocus={autoFocus}
        value={term}
        placeholder={selected ? selected.name : placeholder}
        onChange={(event) => {
          setTerm(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className={`w-full rounded-lg border border-ink-line bg-ink-raised text-paper placeholder:text-paper-faint transition-colors hover:border-paper-faint/40 focus:border-amber/60 ${
          compact ? "px-3 py-1.5 text-sm" : "px-4 py-3 text-base"
        }`}
      />

      {showPanel ? (
        <div className="absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-lg border border-ink-line bg-ink-raised shadow-2xl shadow-black/50">
          {state.status === "loading" ? (
            <div className="space-y-2 p-3">
              {[0, 1, 2].map((row) => (
                <div key={row} className="skeleton h-9 w-full" />
              ))}
            </div>
          ) : state.status === "error" ? (
            <p className="px-4 py-3 text-sm text-amber-soft">{state.message}</p>
          ) : results.length === 0 ? (
            <p className="px-4 py-3 text-sm text-paper-muted">
              No artist matching “{term.trim()}” is in this graph.
            </p>
          ) : (
            <ul id={listboxId} role="listbox" className="max-h-80 overflow-y-auto py-1">
              {results.map((artist, index) => {
                const meta = artistMeta(artist);
                return (
                  <li key={artist.mbid} role="none">
                    <button
                      type="button"
                      id={`${listboxId}-option-${index}`}
                      role="option"
                      aria-selected={index === highlighted}
                      onMouseEnter={() => setHighlighted(index)}
                      onClick={() => choose(artist)}
                      className={`flex w-full items-baseline justify-between gap-3 px-4 py-2 text-left transition-colors ${
                        index === highlighted ? "bg-ink-hover" : ""
                      }`}
                    >
                      <span className="truncate text-paper">{artist.name}</span>
                      {meta ? (
                        <span className="shrink-0 truncate text-xs text-paper-faint">{meta}</span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
