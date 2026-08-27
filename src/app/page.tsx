import Link from "next/link";

import { ArtistSearch } from "@/components/ArtistSearch";
import { Card, ErrorState, SectionHeading, Stat, artistMeta } from "@/components/ui";
import { getFeaturedArtists, getGraphStats } from "@/lib/services";
import { load } from "@/lib/safe";

/**
 * The database is small and read-only between seeds, so the landing page is
 * rendered on the server and revalidated on a timer rather than queried on
 * every visit. On a 0.5 vCPU instance this is the difference between a page
 * that opens instantly and one that waits on four aggregations.
 */
export const revalidate = 300;

const number = (value: number) => value.toLocaleString("en-US");

export default async function HomePage() {
  const [stats, featured] = await Promise.all([
    load(() => getGraphStats()),
    load(() => getFeaturedArtists(14)),
  ]);

  return (
    <div className="space-y-14">
      <section className="animate-fade-up">
        <p className="label">A graph of recording credits</p>
        <h1 className="mt-3 max-w-3xl font-display text-4xl leading-[1.1] sm:text-6xl">
          Every record is a room full of people.
        </h1>
        <p className="mt-5 max-w-2xl text-lg leading-relaxed text-paper-muted">
          Liner Notes reads music the way a credits sleeve does — not as albums and
          artists, but as the web of performers, producers and engineers who keep
          turning up on each other&rsquo;s tracks. Search someone you like and follow
          the credits outward.
        </p>

        <div className="mt-8 max-w-xl">
          <ArtistSearch placeholder="Try Kendrick Lamar, Björk, Thundercat…" />
        </div>
      </section>

      <section>
        {stats.ok ? (
          <div className="grid grid-cols-2 gap-6 border-y border-ink-line py-6 sm:grid-cols-4">
            <Stat value={number(stats.data?.artists ?? 0)} label="Artists" />
            <Stat value={number(stats.data?.recordings ?? 0)} label="Recordings" />
            <Stat value={number(stats.data?.credits ?? 0)} label="Credits" />
            <Stat value={number(stats.data?.genres ?? 0)} label="Genres" />
          </div>
        ) : (
          <ErrorState title={stats.error.userMessage} hint={stats.error.publicHint}>
            <p className="text-sm text-paper-faint">
              The pages below will stay empty until the connection recovers. Nothing is
              cached client-side, so a refresh is enough once it does.
            </p>
          </ErrorState>
        )}
      </section>

      <section className="grid gap-5 md:grid-cols-2">
        <Link href="/path" className="group">
          <Card className="h-full transition-colors group-hover:border-amber/40">
            <p className="label">Multi-hop</p>
            <h2 className="mt-2 font-display text-2xl">Connect two artists</h2>
            <p className="mt-2 text-paper-muted">
              Pick any two people and watch the shortest chain of shared credits between
              them assemble — track by track, role by role.
            </p>
            <p className="mt-4 text-sm text-amber-soft">Find a path &rarr;</p>
          </Card>
        </Link>

        <Link href="/scenes" className="group">
          <Card className="h-full transition-colors group-hover:border-amber/40">
            <p className="label">Across the whole graph</p>
            <h2 className="mt-2 font-display text-2xl">Who bridges scenes?</h2>
            <p className="mt-2 text-paper-muted">
              Some people work in one room their whole career. Others get called into
              every room there is. This ranks them by how far their collaborators spread.
            </p>
            <p className="mt-4 text-sm text-amber-soft">See the bridges &rarr;</p>
          </Card>
        </Link>
      </section>

      <section>
        <SectionHeading
          title="Start somewhere"
          hint="These are the artists the dataset was crawled outward from, so their corner of the graph is the densest."
        />
        {featured.ok && featured.data.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {featured.data.map((artist) => {
              const meta = artistMeta(artist);
              return (
                <Link
                  key={artist.mbid}
                  href={`/artist/${artist.mbid}`}
                  className="card group flex items-baseline justify-between gap-3 px-4 py-3 transition-colors hover:border-amber/40 hover:bg-ink-hover"
                >
                  <span className="truncate font-medium transition-colors group-hover:text-amber-soft">
                    {artist.name}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-paper-faint">
                    {number(artist.creditCount)}
                  </span>
                  {meta ? <span className="sr-only">{meta}</span> : null}
                </Link>
              );
            })}
          </div>
        ) : featured.ok ? (
          <p className="text-paper-muted">
            No artists loaded yet. Run <code className="font-mono text-sm">npm run seed</code> to
            populate the database.
          </p>
        ) : (
          <ErrorState title={featured.error.userMessage} hint={featured.error.publicHint} />
        )}
      </section>
    </div>
  );
}
