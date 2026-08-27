"use client";

import { useEffect, useState } from "react";

type Health =
  | { state: "checking" }
  | { state: "ok"; latencyMs: number }
  | { state: "down"; message: string; hint?: string };

/**
 * A live indicator for the CognoDB connection.
 *
 * The app is useless without the database, so rather than letting every page
 * fail on its own terms, the header says plainly whether the connection is up.
 * When it is down the dot turns amber and the tooltip explains what that means
 * — the same information the pages themselves fall back to.
 */
export function DatabaseStatus() {
  const [health, setHealth] = useState<Health>({ state: "checking" });

  useEffect(() => {
    let cancelled = false;

    async function check() {
      try {
        const response = await fetch("/api/health", { cache: "no-store" });
        const body = await response.json();
        if (cancelled) return;
        setHealth(
          body.ok
            ? { state: "ok", latencyMs: body.latencyMs }
            : { state: "down", message: body.message ?? "Database unreachable", hint: body.hint },
        );
      } catch {
        if (!cancelled) {
          setHealth({ state: "down", message: "Could not reach the application server." });
        }
      }
    }

    check();
    // Slow poll: enough to notice a paused instance coming back, not enough to
    // be a meaningful load on a 0.5 vCPU database.
    const timer = setInterval(check, 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const dot =
    health.state === "ok"
      ? "bg-emerald-400"
      : health.state === "down"
        ? "bg-amber"
        : "bg-paper-faint";

  const title =
    health.state === "ok"
      ? `Connected to CognoDB (${health.latencyMs} ms)`
      : health.state === "down"
        ? `${health.message}${health.hint ? ` ${health.hint}` : ""}`
        : "Checking the database connection…";

  return (
    <div
      className="flex shrink-0 items-center gap-2"
      title={title}
      aria-live="polite"
    >
      <span
        className={`h-2 w-2 rounded-full ${dot} ${health.state === "checking" ? "animate-pulse" : ""}`}
        aria-hidden
      />
      <span className="label hidden lg:inline">
        {health.state === "ok" ? "CognoDB" : health.state === "down" ? "Offline" : "…"}
      </span>
      <span className="sr-only">{title}</span>
    </div>
  );
}
