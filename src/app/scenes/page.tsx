import type { Metadata } from "next";

import { ArtistLink, Card, EmptyState, ErrorState, SectionHeading, Tag } from "@/components/ui";
import { getMostConnected, getSceneBridges } from "@/lib/services";
import { load } from "@/lib/safe";

export const metadata: Metadata = {
  title: "Scene bridges",
  description:
    "The artists whose collaborators span the widest range of genres, and the most connected people in the graph.",
};

/**
 * Both queries on this page scan a few hundred well-connected artists and
 * aggregate over their neighbourhoods. That is far too expensive to run per
 * visit on a 0.5 vCPU instance, and the answer only changes when the database
 * is re-seeded — so the page is rendered once an hour and served from cache.
 */
export const revalidate = 900;

export default async function ScenesPage() {
  const [bridges, connected] = await Promise.all([
    load(() => getSceneBridges(12)),
    load(() => getMostConnected(12)),
  ]);

  return (
    <div className="space-y-12">
      <header className="max-w-2xl">
        <p className="label">Across the whole graph</p>
        <h1 className="mt-2 font-display text-4xl leading-tight sm:text-5xl">
          Who bridges scenes?
        </h1>
        <p className="mt-4 text-lg leading-relaxed text-paper-muted">
          Genre lives on the people someone works with, not on the person. So instead of
          asking what an artist plays, this asks how many different rooms they get called
          into — the reach of their collaborators, not their own label.
        </p>
      </header>

      <section>
        <SectionHeading
          title="Widest reach"
          hint="Ranked by the number of distinct genres represented among their direct collaborators."
        />
        {bridges.ok && bridges.data.length > 0 ? (
          <ol className="space-y-3">
            {bridges.data.map((entry, index) => (
              <li key={entry.artist.mbid}>
                <Card className="!p-4">
                  <div className="flex items-baseline gap-4">
                    <span className="font-mono text-sm text-paper-faint">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                        <ArtistLink artist={entry.artist} className="text-lg" />
                        <span className="font-mono text-xs text-paper-faint">
                          {entry.genreSpan} genres · {entry.peerCount} collaborators
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {entry.genres.slice(0, 8).map((genre) => (
                          <Tag key={genre}>{genre}</Tag>
                        ))}
                      </div>
                    </div>
                  </div>
                </Card>
              </li>
            ))}
          </ol>
        ) : bridges.ok ? (
          <EmptyState title="Not enough tagged collaborators to rank anyone yet.">
            Seed the database with <code className="font-mono">npm run seed</code> first.
          </EmptyState>
        ) : (
          <ErrorState title={bridges.error.userMessage} hint={bridges.error.publicHint} />
        )}
      </section>

      <section>
        <SectionHeading
          title="Most connected"
          hint="By distinct collaborators rather than track count — a session player on one long album should not outrank someone who has worked with fifty different people."
        />
        {connected.ok && connected.data.length > 0 ? (
          <ol className="grid gap-3 sm:grid-cols-2">
            {connected.data.map((entry, index) => (
              <li key={entry.artist.mbid} className="card flex items-baseline gap-4 px-4 py-3">
                <span className="font-mono text-sm text-paper-faint">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <ArtistLink artist={entry.artist} className="min-w-0 flex-1 truncate" />
                <span className="shrink-0 font-mono text-xs text-paper-faint">
                  {entry.collaboratorCount}
                </span>
              </li>
            ))}
          </ol>
        ) : connected.ok ? (
          <EmptyState title="No data yet." />
        ) : (
          <ErrorState title={connected.error.userMessage} hint={connected.error.publicHint} />
        )}
      </section>
    </div>
  );
}
