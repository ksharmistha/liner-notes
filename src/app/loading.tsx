import { Skeleton } from "@/components/ui";

/**
 * Route-level loading state.
 *
 * Shaped like the pages it stands in for — a heading, a stat row, a grid — so
 * the layout does not lurch when the data lands. Queries against the free-tier
 * instance take a few hundred milliseconds, which is exactly long enough for
 * a blank screen to feel broken.
 */
export default function Loading() {
  return (
    <div className="space-y-10" aria-busy role="status" aria-label="Loading">
      <div className="space-y-4">
        <Skeleton className="h-3 w-28" />
        <Skeleton className="h-12 w-3/4 max-w-xl" />
        <Skeleton className="h-5 w-full max-w-2xl" />
      </div>
      <div className="grid grid-cols-3 gap-6 border-y border-ink-line py-6">
        {[0, 1, 2].map((cell) => (
          <div key={cell} className="space-y-2">
            <Skeleton className="h-8 w-20" />
            <Skeleton className="h-3 w-16" />
          </div>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {[0, 1, 2, 3].map((cell) => (
          <Skeleton key={cell} className="h-28 w-full rounded-xl" />
        ))}
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
