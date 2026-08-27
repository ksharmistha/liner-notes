"use client";

import Link from "next/link";
import { useEffect } from "react";

/**
 * Last-resort boundary.
 *
 * Expected failures — an unreachable database, a query that timed out — are
 * caught in the pages themselves and rendered in place. Anything that reaches
 * here is a genuine bug, so it is logged and reported honestly rather than
 * dressed up as a temporary glitch.
 */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="mx-auto max-w-xl py-16 text-center">
      <p className="label">Something broke</p>
      <h1 className="mt-3 font-display text-4xl">That didn&rsquo;t work.</h1>
      <p className="mt-4 text-paper-muted">
        An unexpected error stopped this page from rendering. It has been logged.
      </p>
      {error.digest ? (
        <p className="mt-2 font-mono text-xs text-paper-faint">ref {error.digest}</p>
      ) : null}
      <div className="mt-8 flex items-center justify-center gap-4">
        <button
          type="button"
          onClick={reset}
          className="rounded-lg bg-amber px-5 py-2.5 font-medium text-ink transition-colors hover:bg-amber-soft"
        >
          Try again
        </button>
        <Link href="/" className="text-sm text-paper-muted hover:text-paper">
          Back to the start
        </Link>
      </div>
    </div>
  );
}
