import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { CollaborationMap } from "@/components/CollaborationMap";
import {
  ArtistLink,
  Card,
  EmptyState,
  ErrorState,
  SectionHeading,
  Stat,
  Tag,
  artistMeta,
} from "@/components/ui";
import { load } from "@/lib/safe";
import {
  getArtistProfile,
  getCollaborators,
  getMemberships,
  getNearMisses,
  getNeighbourhood,
  getSoleConnectors,
} from "@/lib/services";

type Params = { params: Promise<{ mbid: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { mbid } = await params;
  const profile = await load(() => getArtistProfile(mbid));
  const name = profile.ok ? profile.data?.artist.name : undefined;
  return {
    title: name ?? "Artist",
    description: name ? `Who ${name} has recorded with, and how they connect to everyone else.` : undefined,
  };
}

export default async function ArtistPage({ params }: Params) {
  const { mbid } = await params;

  const profileResult = await load(() => getArtistProfile(mbid));

  // A dead database and a genuinely unknown artist need different pages: one is
  // temporary and one is permanent, and telling them apart is the difference
  // between "try again" and "you took a wrong turn".
  if (!profileResult.ok) {
    return (
      <ErrorState title={profileResult.error.userMessage} hint={profileResult.error.publicHint}>
        <Link href="/" className="text-sm text-amber-soft hover:underline">
          Back to the start &rarr;
        </Link>
      </ErrorState>
    );
  }
  if (!profileResult.data) notFound();

  const profile = profileResult.data;

  const [collaborators, neighbourhood, memberships, soleConnectors, nearMisses] = await Promise.all([
    load(() => getCollaborators(mbid, 36)),
    load(() => getNeighbourhood(mbid, 24)),
    load(() => getMemberships(mbid)),
    load(() => getSoleConnectors(mbid)),
    load(() => getNearMisses(mbid)),
  ]);

  const meta = artistMeta(profile.artist);

  return (
    <div className="space-y-12">
      <header className="animate-fade-up">
        <p className="label">Artist</p>
        <h1 className="mt-2 font-display text-4xl leading-tight sm:text-5xl">
          {profile.artist.name}
        </h1>
        {meta ? <p className="mt-2 text-paper-muted">{meta}</p> : null}

        {profile.genres.length > 0 ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {profile.genres.map((genre) => (
              <Tag key={genre}>{genre}</Tag>
            ))}
          </div>
        ) : null}

        <div className="mt-7 grid grid-cols-3 gap-6 border-y border-ink-line py-5">
          <Stat value={profile.recordingCount.toLocaleString("en-US")} label="Recordings" />
          <Stat value={profile.collaboratorCount.toLocaleString("en-US")} label="Collaborators" />
          <Stat value={profile.artist.creditCount.toLocaleString("en-US")} label="Credits" />
        </div>

        {memberships.ok && (memberships.data.partOf.length > 0 || memberships.data.members.length > 0) ? (
          <div className="mt-5 space-y-1.5 text-sm text-paper-muted">
            {memberships.data.partOf.length > 0 ? (
              <p>
                <span className="label mr-2">Member of</span>
                {memberships.data.partOf.map((entry, index) => (
                  <span key={entry.artist.mbid}>
                    {index > 0 ? ", " : ""}
                    <ArtistLink artist={entry.artist} />
                    {entry.beginYear ? (
                      <span className="text-paper-faint">
                        {" "}
                        ({entry.beginYear}
                        {entry.endYear ? `–${entry.endYear}` : "–"})
                      </span>
                    ) : null}
                  </span>
                ))}
              </p>
            ) : null}
            {memberships.data.members.length > 0 ? (
              <p>
                <span className="label mr-2">Members</span>
                {memberships.data.members.map((entry, index) => (
                  <span key={entry.artist.mbid}>
                    {index > 0 ? ", " : ""}
                    <ArtistLink artist={entry.artist} />
                  </span>
                ))}
              </p>
            ) : null}
          </div>
        ) : null}
      </header>

      <section>
        <SectionHeading
          title="The room around them"
          hint="Direct collaborators, positioned by how tightly they cluster. Grey lines mark collaborations between the others that this artist had nothing to do with."
          action={
            <Link
              href={`/path?from=${profile.artist.mbid}`}
              className="shrink-0 rounded-lg border border-ink-line px-3 py-1.5 text-sm text-paper-muted transition-colors hover:border-amber/50 hover:text-paper"
            >
              Connect to someone &rarr;
            </Link>
          }
        />
        {neighbourhood.ok && neighbourhood.data && neighbourhood.data.ring.length > 0 ? (
          <Card className="!p-3 sm:!p-4">
            <CollaborationMap data={neighbourhood.data} />
          </Card>
        ) : neighbourhood.ok ? (
          <EmptyState title="No collaborators in the graph for this artist.">
            This dataset is a crawled slice of MusicBrainz, so someone can be present
            without their credits being.
          </EmptyState>
        ) : (
          <ErrorState title={neighbourhood.error.userMessage} hint={neighbourhood.error.publicHint} />
        )}
      </section>

      <section>
        <SectionHeading
          title="Worked with"
          hint="Ordered by how many recordings they share. There is no stored 'collaboration' — this is derived by walking artist → recording → artist."
        />
        {collaborators.ok && collaborators.data.length > 0 ? (
          <ul className="grid gap-3 md:grid-cols-2">
            {collaborators.data.map((entry) => (
              <li key={entry.artist.mbid} className="card p-4">
                <div className="flex items-baseline justify-between gap-3">
                  <ArtistLink artist={entry.artist} className="truncate" />
                  <span className="shrink-0 font-mono text-xs text-paper-faint">
                    {entry.sharedCount} track{entry.sharedCount === 1 ? "" : "s"}
                  </span>
                </div>
                {entry.roles.length > 0 ? (
                  <p className="mt-1.5 text-xs text-paper-faint">{entry.roles.join(" · ")}</p>
                ) : null}
                {entry.sharedExamples.length > 0 ? (
                  <ul className="mt-2.5 space-y-1">
                    {entry.sharedExamples.slice(0, 3).map((recording) => (
                      <li key={recording.mbid} className="truncate text-sm">
                        <Link
                          href={`/recording/${recording.mbid}`}
                          className="text-paper-muted transition-colors hover:text-paper"
                        >
                          {recording.title}
                          {recording.year ? (
                            <span className="text-paper-faint"> · {recording.year}</span>
                          ) : null}
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        ) : collaborators.ok ? (
          <EmptyState title="No shared credits found." />
        ) : (
          <ErrorState title={collaborators.error.userMessage} hint={collaborators.error.publicHint} />
        )}
      </section>

      <section className="grid gap-5 lg:grid-cols-2">
        <div>
          <SectionHeading
            title="Sole connectors"
            hint="People who are this artist's only route to part of their extended network. Remove them and the connection disappears."
          />
          {soleConnectors.ok && soleConnectors.data.length > 0 ? (
            <ul className="space-y-3">
              {soleConnectors.data.map((entry) => (
                <li key={entry.artist.mbid} className="card p-4">
                  <div className="flex items-baseline justify-between gap-3">
                    <ArtistLink artist={entry.artist} />
                    <span className="shrink-0 font-mono text-xs text-amber-soft">
                      {entry.unlockedCount} only via them
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm text-paper-faint">
                    {entry.examples.map((example) => example.name).join(", ")}
                  </p>
                </li>
              ))}
            </ul>
          ) : soleConnectors.ok ? (
            <EmptyState title="No single point of connection here.">
              Every second-degree collaborator can be reached more than one way — a sign
              of a well-connected corner of the graph.
            </EmptyState>
          ) : (
            <ErrorState title={soleConnectors.error.userMessage} hint={soleConnectors.error.publicHint} />
          )}
        </div>

        <div>
          <SectionHeading
            title="Near misses"
            hint="Two degrees away, plenty of people in common, never once on the same track."
          />
          {nearMisses.ok && nearMisses.data.length > 0 ? (
            <ul className="space-y-3">
              {nearMisses.data.map((entry) => (
                <li key={entry.artist.mbid} className="card p-4">
                  <div className="flex items-baseline justify-between gap-3">
                    <ArtistLink artist={entry.artist} />
                    <span className="shrink-0 font-mono text-xs text-paper-faint">
                      {entry.mutualCount} in common
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm text-paper-faint">
                    via {entry.mutuals.map((mutual) => mutual.name).join(", ")}
                  </p>
                </li>
              ))}
            </ul>
          ) : nearMisses.ok ? (
            <EmptyState title="Nobody close enough to count as a near miss." />
          ) : (
            <ErrorState title={nearMisses.error.userMessage} hint={nearMisses.error.publicHint} />
          )}
        </div>
      </section>
    </div>
  );
}
