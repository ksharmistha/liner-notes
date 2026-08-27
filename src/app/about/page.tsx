import type { Metadata } from "next";
import Link from "next/link";

import { Card, SectionHeading } from "@/components/ui";
import { DataModelDiagram } from "@/components/DataModelDiagram";

export const metadata: Metadata = {
  title: "How it works",
  description:
    "The data model behind Liner Notes, why the credits live in a graph database, and where the data comes from.",
};

export default function AboutPage() {
  return (
    <div className="space-y-12">
      <header className="max-w-2xl">
        <p className="label">Behind the app</p>
        <h1 className="mt-2 font-display text-4xl leading-tight sm:text-5xl">How it works</h1>
        <p className="mt-4 text-lg leading-relaxed text-paper-muted">
          Liner Notes is a small application over a graph database. The interesting part
          is not the interface — it is that the questions it answers are questions about
          connections, and the storage is shaped the same way as the questions.
        </p>
      </header>

      <section>
        <SectionHeading
          title="The data model"
          hint="Three kinds of node, five kinds of relationship. Everything the app shows is a traversal of this."
        />
        <Card className="!p-4 sm:!p-6">
          <DataModelDiagram />
        </Card>
      </section>

      <section className="grid gap-5 lg:grid-cols-2">
        <Card>
          <SectionHeading title="Why a graph database?" />
          <div className="space-y-3 text-paper-muted">
            <p>
              There is no <em>collaboration</em> stored anywhere in this database. What
              exists is a credit: a person attached to a recording, with a role. Every
              question the app answers is derived by walking those credits.
            </p>
            <p>
              &ldquo;Who has Thundercat worked with?&rdquo; is{" "}
              <code className="font-mono text-sm text-paper">
                artist → recording ← artist
              </code>
              . &ldquo;How do these two connect?&rdquo; is the same step repeated an
              unknown number of times. In a relational schema that second one is a
              recursive CTE with cycle detection over a self-joined credits table, and
              the depth is not known until you find the answer.
            </p>
            <p>
              The awkwardness compounds. &ldquo;Sole connectors&rdquo; needs the second
              degree, an anti-join against the first, and a count grouped by the{" "}
              <em>intermediate</em> node. Here it is four lines of Cypher that look like
              the sentence that describes them.
            </p>
          </div>
        </Card>

        <Card>
          <SectionHeading title="Where the data comes from" />
          <div className="space-y-3 text-paper-muted">
            <p>
              Real credits from{" "}
              <a
                className="link-quiet"
                href="https://musicbrainz.org"
                target="_blank"
                rel="noreferrer"
              >
                MusicBrainz
              </a>
              , crawled outward from about fifty artists chosen to span scenes that
              overlap — jazz and hip-hop, rock and electronic. The crawl keeps only
              recordings with more than one person on them, then prunes anyone who
              appears just once.
            </p>
            <p>
              So this is a slice, not the whole world. When the app says two artists do
              not connect, it means they do not connect{" "}
              <em>inside this slice</em>. That is worth remembering before drawing any
              grand conclusions from a missing path.
            </p>
            <p className="text-sm text-paper-faint">
              MusicBrainz core data is public domain; the crawler respects their
              one-request-per-second rate limit and caches every response.
            </p>
          </div>
        </Card>
      </section>

      <section>
        <SectionHeading
          title="The queries worth reading"
          hint="All of them live in one file, src/cypher/queries.ts, as parameterised constants."
        />
        <div className="grid gap-4 md:grid-cols-3">
          {[
            {
              title: "Shortest path",
              body: "A variable-length traversal between two artists, up to five collaborations deep. Returns the whole route — nodes and relationships — in one round trip, which is why the result can narrate itself.",
              href: "/path",
              cta: "Try it",
            },
            {
              title: "Sole connectors",
              body: "Artists two degrees out, grouped by how many first-degree collaborators lead to them. Where the answer is exactly one, that person is a cut vertex for that corner of the network.",
              href: "/",
              cta: "On any artist page",
            },
            {
              title: "Scene bridges",
              body: "Genre lives on the collaborators, not the artist, so this aggregates tags across each person's neighbourhood to measure reach rather than self-description.",
              href: "/scenes",
              cta: "See the ranking",
            },
          ].map((item) => (
            <Card key={item.title} className="flex flex-col">
              <h3 className="font-display text-xl">{item.title}</h3>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-paper-muted">{item.body}</p>
              <Link href={item.href} className="mt-4 text-sm text-amber-soft hover:underline">
                {item.cta} &rarr;
              </Link>
            </Card>
          ))}
        </div>
      </section>

      <section>
        <Card>
          <SectionHeading title="Running against half a vCPU" />
          <div className="space-y-3 text-paper-muted">
            <p>
              The hosted demo runs on a CognoDB free (c0) instance: 0.5 burstable vCPU,
              256 MB of RAM. That constraint shows up all over the code, deliberately and
              visibly.
            </p>
            <ul className="ml-5 list-disc space-y-1.5">
              <li>
                Two properties are denormalised onto each artist at seed time —{" "}
                <code className="font-mono text-sm text-paper">searchName</code> and{" "}
                <code className="font-mono text-sm text-paper">creditCount</code> — both
                indexed, both there to keep interactive queries cheap.
              </li>
              <li>
                The second-degree analyses are bounded to an artist&rsquo;s closest
                collaborators. The full expansion from a hub artist is tens of thousands
                of paths and the answer barely moves.
              </li>
              <li>
                Whole-graph pages are rendered on the server and revalidated on a timer
                rather than queried per visit.
              </li>
              <li>
                Search is debounced and in-flight requests are cancelled, so typing a
                name costs one query rather than eight.
              </li>
            </ul>
          </div>
        </Card>
      </section>
    </div>
  );
}
