# Liner Notes

**A collaboration graph for recorded music, backed by [CognoDB](https://console.cognodb.com).**

Liner Notes reads music the way a credits sleeve does — not as albums and artists, but as
the web of performers, producers and engineers who keep turning up on each other's tracks.
Search someone, see the room around them, and trace the shortest chain of real credits
between any two people in the graph.

- **Live demo:** _(add your deployment URL here)_
- **Screen recording:** _(add your recording link here)_

### A worked example

Ask it how **Kendrick Lamar** connects to **Björk**, and it answers in two degrees:

> **Kendrick Lamar** — *sang on* — **"Yeah Right"** (2017)
> — *…where the mixing engineer is* — **Mark "Spike" Stent**
> — *who mixed* — **"All Neon Like"** (1997) — *…where the main artist is* — **Björk**

A mixing engineer nobody would think to look for is the bridge. Nothing in the database
says Kendrick and Björk are related; the path is discovered by traversing credits, and the
role on every hop comes back in the same query, which is why the result can narrate itself
rather than just report a number.

Run it yourself and you may get a different chain of the same length — several two-degree
routes exist between these two, and `shortestPath` returns one of them rather than
enumerating all. Worth knowing before you assume the answer is unique.

---

## Contents

- [What it does](#what-it-does)
- [Why a graph database?](#why-a-graph-database)
- [The data model](#the-data-model)
- [The queries](#the-queries)
- [Where the data comes from](#where-the-data-comes-from)
- [Setup](#setup)
- [Deploying](#deploying)
- [Project structure](#project-structure)
- [Engineering notes](#engineering-notes)
- [Screenshots](#screenshots)

---

## What it does

| Page | What you can do |
| --- | --- |
| `/` | Search any artist in the graph; see how big the graph is and where to start. |
| `/artist/[mbid]` | An artist's credits, genres, band memberships, a force-directed map of the room around them, everyone they've worked with, plus two analyses: **sole connectors** and **near misses**. |
| `/path` | Pick two artists and trace the shortest chain of shared credits between them, step by step. |
| `/scenes` | Graph-wide: who bridges the most genres, and who has the most distinct collaborators. |
| `/recording/[mbid]` | Full credits for one recording, split into performed / produced / engineered. |
| `/about` | The data model and the reasoning, in the app itself. |

---

## Why a graph database?

**There is no `collaboration` stored anywhere in this database.** What exists is a *credit*:
a person attached to a recording, with a role. Every question the application answers is
derived by walking those credits at query time.

That single fact is the whole argument.

#### 1. The central relationship is derived, not stored

"Who has Thundercat worked with?" is:

```cypher
(a:Artist)-[:PERFORMED_ON|PRODUCED|ENGINEERED]->(:Recording)<-[…]-(b:Artist)
```

In a relational schema this is a self-join of `credits` against itself on `recording_id`.
That much SQL is fine. The problem is what comes next.

#### 2. The interesting questions have unknown depth

"How do these two artists connect?" is the same two-hop step repeated an unknown number of
times. You cannot write it as a fixed join, because you do not know how many joins you need
until you have found the answer. SQL's answer is a recursive CTE with explicit cycle
detection, a depth counter, and a manual shortest-path selection over the result set.

Cypher's answer is the pattern with a `*` on it:

```cypher
MATCH path = shortestPath((a)-[:PERFORMED_ON|PRODUCED|ENGINEERED*..10]-(b))
```

And critically: the traversal returns **the whole path** — every node and every relationship
with its properties — in one round trip. That is why the UI can *narrate* the route
("played fretless bass on…", "…where the producer is…") instead of just reporting a number.
Reconstructing that from a recursive CTE means a second pass to re-fetch every hop.

#### 3. Some questions are about the shape of the neighbourhood

The **sole connectors** query asks: *which people are this artist's only route to part of
their extended network?* For every artist two degrees away, count how many first-degree
collaborators lead to them; where the answer is exactly one, that person is a cut vertex.

Relationally that is: a recursive step to reach the second degree, an anti-join against the
first degree to drop people already known directly, a `GROUP BY` on the **intermediate**
node rather than on either endpoint, and a `HAVING COUNT(DISTINCT via) = 1` — all over a
credits table self-joined against itself twice. In Cypher the query and the sentence that
describes it have the same shape ([`SOLE_CONNECTORS`](src/cypher/queries.ts)).

#### 4. Negative patterns are cheap

**Near misses** — artists two degrees away who have *never* shared a credit — hinge on
`NOT (a)-[…]->(:Recording)<-[…]-(candidate)`. A graph engine answers "no path of this shape
exists" by trying to expand and failing immediately. The relational equivalent is a
`NOT EXISTS` correlated subquery repeating the join you just did positively.

#### 5. Attributes that live on the neighbours, not the node

**Scene bridges** ranks artists by how many distinct genres their *collaborators* span. It
is not asking what someone plays — it is asking how many different rooms they get called
into. A genre column on an `artists` table cannot answer that at any price; it requires
aggregating a property across a traversed neighbourhood.

#### What a relational schema would still do better

Worth saying plainly, since it is the other half of the judgement: if the product were
"list every recording released in 1998, paginated, sorted by title", Postgres would win
comfortably. This dataset is small, the writes are a batch load, and the reads are all
neighbourhood-shaped — which is precisely the case where a graph earns its place.

---

## The data model

Three node labels, five relationship types.

```mermaid
graph LR
  A["<b>:Artist</b><br/>mbid (unique)<br/>name, searchName<br/>type, country, area<br/>beginYear, endYear<br/>creditCount, isSeed"]
  R["<b>:Recording</b><br/>mbid (unique)<br/>title<br/>year, lengthSec"]
  G["<b>:Genre</b><br/>name (unique)"]

  A -- "PERFORMED_ON<br/>{ role, detail, billing }" --> R
  A -- "PRODUCED<br/>{ role, detail }" --> R
  A -- "ENGINEERED<br/>{ role, detail }" --> R
  A -- "TAGGED_AS { count }" --> G
  A -- "MEMBER_OF<br/>{ beginYear, endYear }" --> A
```

> The same diagram is rendered as SVG inside the app at [`/about`](src/components/DataModelDiagram.tsx).

### Why these three relationship types

MusicBrainz reports roughly forty distinct artist-to-recording relationship types
(`producer`, `vocal`, `instrument`, `mix`, `mastering`, `remixer`, `orchestrator`, …).
Modelling all forty as relationship types would make every traversal unreadable; modelling
them all as one type with a `role` property would throw away a distinction the queries
actually use.

They collapse into the three things that are *semantically* different:

| Type | Means | Examples of `role` |
| --- | --- | --- |
| `PERFORMED_ON` | You are **heard** on the recording | `main artist`, `vocals`, `instrument`, `programming` |
| `PRODUCED` | You **shaped** it | `producer`, `co-producer`, `remixer`, `arranger` |
| `ENGINEERED` | You **captured** it | `engineer`, `mixing engineer`, `mastering engineer` |

The original nuance survives in `role` and `detail` (`instrument` + `fretless bass`), so
nothing is lost — it is just no longer part of the graph's type system. This matters at
query time: "who has *produced* for the most artists" and "who has *played on* the most
records" are different questions, and this split lets each be one pattern.

`MEMBER_OF` is the only relationship joining two artists directly, which is what lets the
app say "Thom Yorke → Radiohead" without inventing a recording that does not exist.

### Two denormalised properties

`Artist.searchName` (lowercased name) and `Artist.creditCount` (degree) are computed by the
seed script, not at query time, and both are indexed. They exist because the demo runs on a
free `c0` instance — 0.5 burstable vCPU, 256 MB RAM — where a `toLower()` over every artist
on each keystroke, or an unfiltered whole-graph aggregation, is the difference between a
query that answers and one that times out.

---

## The queries

All of them live in one file — [`src/cypher/queries.ts`](src/cypher/queries.ts) — as
parameterised `const` strings. **No query in this codebase is built by concatenating
values.** Everything that varies at runtime arrives through the driver's parameter map.

<details>
<summary><b>Shortest collaboration path</b> — the flagship multi-hop traversal</summary>

```cypher
MATCH (a:Artist {mbid: $fromMbid}), (b:Artist {mbid: $toMbid})
MATCH path = shortestPath((a)-[:PERFORMED_ON|PRODUCED|ENGINEERED*..8]-(b))
RETURN
  [n IN nodes(path) | { kind: head(labels(n)), mbid: n.mbid, name: n.name, title: n.title, year: n.year }] AS nodes,
  [r IN relationships(path) | { kind: type(r), role: r.role, detail: r.detail,
                                billing: r.billing, fromMbid: startNode(r).mbid, toMbid: endNode(r).mbid }] AS edges,
  length(path) AS hops
```

Each step alternates Artist → Recording → Artist, so **two degrees of separation is a
four-relationship path** and a depth of 8 searches four collaborations deep.

Two implementation notes worth knowing:

- **The depth bound cannot be a parameter.** `*..$max` is not valid Cypher — the bound is
  part of the pattern, not a value. So the supported depths (4, 6, 8, 10) exist as four
  pre-built constants and the API validates the request against that closed set before
  selecting one. No request data ever reaches query text.
- **`shortestPath` is a Neo4j extension, not openCypher core.** The app does not assume
  CognoDB has it: the first path request probes, and if the construct is rejected the
  service falls back to fixed-length pattern matching at each even depth in ascending
  order — which still returns a genuinely shortest path. The capability answer is cached
  for the life of the process. See `findCollaborationPath` in
  [`src/lib/services.ts`](src/lib/services.ts).

</details>

<details>
<summary><b>Sole connectors</b> — cut vertices in an artist's local network</summary>

```cypher
MATCH (a:Artist {mbid: $mbid})-[:PERFORMED_ON|PRODUCED|ENGINEERED]->(rec:Recording)
      <-[:PERFORMED_ON|PRODUCED|ENGINEERED]-(via:Artist)
WHERE via.mbid <> $mbid
WITH a, via, count(DISTINCT rec) AS closeness
ORDER BY closeness DESC, via.name ASC
LIMIT $viaLimit
WITH a, collect(via) AS vias
UNWIND vias AS via
MATCH (via)-[:PERFORMED_ON|PRODUCED|ENGINEERED]->(:Recording)
      <-[:PERFORMED_ON|PRODUCED|ENGINEERED]-(far:Artist)
WHERE far.mbid <> $mbid
  AND NOT far IN vias
  AND NOT (a)-[:PERFORMED_ON|PRODUCED|ENGINEERED]->(:Recording)<-[…]-(far)
WITH far, collect(DISTINCT via) AS routes
WHERE size(routes) = 1
...
```

The grouped count is over the **intermediate** node, and the filter is on the size of that
group. This is the query that is genuinely painful without a graph.

Bounded deliberately: only the artist's `$viaLimit` closest collaborators are considered as
routes. An unbounded second-degree expansion from a hub artist is tens of thousands of
paths on half a vCPU, and the answer barely moves past the first couple of dozen. The
bound is stated in the query's comment rather than hidden.

</details>

<details>
<summary><b>Near misses</b> — a negative pattern</summary>

Artists two degrees away who have never shared a credit, ranked by mutual collaborators.
Hinges on `NOT (a)-[…]->(:Recording)<-[…]-(candidate)`.

</details>

<details>
<summary><b>Scene bridges</b> — aggregating a property across the neighbourhood</summary>

Ranks artists by how many distinct genres are represented among their direct
collaborators. Genre lives on the *neighbours*, so this measures reach rather than
self-description. Filtered by the denormalised `creditCount` so the scan starts from a few
hundred well-connected artists instead of every node.

</details>

<details>
<summary><b>Collaborators, neighbourhood, search, stats</b></summary>

- `ARTIST_COLLABORATORS` — the two-hop derivation, returning the shared recordings and
  roles as evidence in the same pass.
- `NEIGHBOURHOOD_RING` + `NEIGHBOURHOOD_LINKS` — the force-directed map. The second query
  finds the edges *between* ring members, which is what makes the picture worth drawing;
  it is kept separate so an artist whose collaborators have never met still gets a ring
  instead of an empty result.
- `SEARCH_ARTISTS` — substring match on the denormalised `searchName`, ranked so exact and
  prefix matches sort ahead of substring hits. Worth being precise about the index here: the
  `artist_search_name` index serves the `STARTS WITH` ranking, but a `CONTAINS` predicate
  still scans the label. At a few thousand artists that is sub-millisecond and the
  simplicity is worth it; at a few hundred thousand it would want a full-text index.
- `GRAPH_STATS`, `FEATURED_ARTISTS`, `MOST_CONNECTED`, `RECORDING_CREDITS`.

</details>

---

## Where the data comes from

Real credits from [MusicBrainz](https://musicbrainz.org), crawled outward from ~50 artists
chosen to span scenes that genuinely overlap — jazz and hip-hop through Flying Lotus,
Thundercat and Robert Glasper; rock and electronic through Radiohead, Björk and Four Tet.
That overlap is what makes the "who bridges two scenes?" questions interesting rather than
trivially empty.

The crawl, in [`scripts/fetch-musicbrainz.ts`](scripts/fetch-musicbrainz.ts):

1. Resolve each root to a MusicBrainz id.
2. Page through each root's recordings, reading both the credit line (who is billed) and
   the relationships (who produced, played, engineered). **Keep only recordings involving
   more than one person** — a solo track adds a node and no edge.
3. Crawl the most frequently occurring collaborators too. This is what closes triangles;
   without it the graph is a set of stars rather than a connected scene.
4. Prune artists appearing on a single recording, then fetch full details for the rest.

The dataset this produces is **3,224 artists, 7,840 recordings and
38,624 credits** across 362 genres, plus 236 band memberships —
small enough for the free tier's 1 GB disk with room to spare, and dense enough that the
traversals have something to find. Every interactive query returns in well under a second on
that data.

The crawl that produced it made 2,304 network requests over about two hours, held to
MusicBrainz's one-request-per-second limit, with 1,286 further requests served from the
on-disk cache.

### Known caveats in the data

Worth stating plainly, because they are visible in the app and a reviewer will spot them:

- **Aliases are separate entities.** MusicBrainz models a production alias as its own
  artist, so Flying Lotus and Steven Ellison both appear in Thundercat's collaborators —
  they are the same person. Merging them would mean resolving MusicBrainz's
  `is person`/alias relationships, which is a real piece of work rather than a one-line
  fix, and doing it badly would silently collapse genuinely distinct artists who share a
  name. Left unmerged deliberately.
- **Tags are crowd-sourced.** Genre comes from MusicBrainz tags, which are votes, not
  authority. The crawler keeps only tags with at least two votes and the top six per
  artist, which removes the worst noise without pretending the result is a taxonomy.
- **Credit coverage is uneven.** Well-documented records carry full engineering credits;
  others carry only the billing line. An artist with few collaborators here may simply be
  under-documented on MusicBrainz rather than genuinely isolated.

**This is a slice, not the whole world.** When the app says two artists do not connect, it
means they do not connect *inside this slice*. The UI says so wherever it matters.

MusicBrainz core data is public domain (CC0); tag data is CC BY-NC-SA 3.0. The crawler
sends a proper `User-Agent`, holds to their one-request-per-second limit, and caches every
response to `data/.cache/` so re-runs are nearly free and an interrupted crawl resumes.

The result is committed as `data/graph.json`, so **seeding a fresh database never touches
the network** and the exact data behind the demo is reviewable in the repository.

---

## Setup

### 1. Create a CognoDB instance

1. Sign up at [console.cognodb.com/signup](https://console.cognodb.com/signup) — the free
   tier needs no credit card.
2. Create a free **c0** instance and pick a region. It provisions in under a minute.
3. Copy the connection details. You get a URI like
   `bolt+s://<instance-id>.databases.cognodb.cloud`, the username `cognodb`, and a
   generated password. **The password is shown exactly once** — save it now.

### 2. Configure

```bash
cp .env.example .env.local
```

Fill in `COGNODB_URI`, `COGNODB_USER` and `COGNODB_PASSWORD`. `.env.local` is gitignored
and no credential is ever committed.

### 3. Install and seed

```bash
npm install
npm run seed          # loads data/graph.json into your instance
npm run verify        # runs every query against the live database and prints results
```

`npm run seed -- --reset` wipes the database first. Seeding is idempotent (everything is
`MERGE`), so a re-run tops the database up rather than duplicating it.

### 4. Run

```bash
npm run dev
```

Open [localhost:3000](http://localhost:3000).

### Optional: develop against a local database

CognoDB speaks the same protocol as Neo4j, so a local container is a drop-in
substitute while developing — no cloud round trip, and no risk of exhausting the free
tier's connection budget:

```bash
docker run -d --name liner-notes-neo4j -p 7687:7687 -p 7474:7474 \
  -e NEO4J_AUTH=neo4j/testpassword123 neo4j:5
```

Then point `.env.local` at `bolt://localhost:7687` with user `neo4j`. There is also a tiny
hand-written fixture for smoke tests, which seeds in about a second:

```bash
npm run seed -- --file test-fixtures/smoke-graph.json --reset
npm run verify
```

Note the one portability caveat this uncovered: `shortestPath` is a Neo4j extension rather
than openCypher core, which is why `findCollaborationPath` probes for it and falls back.

### Optional: rebuild the dataset from MusicBrainz

```bash
MUSICBRAINZ_CONTACT="you@example.com" npm run fetch
```

Takes roughly an hour on a cold cache because of the rate limit. Every response is cached
under `data/.cache/`, so a second run costs nothing and an interrupted crawl resumes.

| Flag | Meaning |
| --- | --- |
| `--pages N` | Pages of recordings per crawl root (100 each). |
| `--expand N` | How many of the busiest collaborators to crawl as well. |
| `--expand-pages N` | Pages per expansion artist. |
| `--min-recordings N` | Drop artists appearing on fewer than N recordings. |
| `--offline` | Build from the response cache only, making no network calls. |
| `--out PATH` | Write the snapshot somewhere other than `data/graph.json`. |

`--offline` is genuinely useful, not just a test hook: it rebuilds a dataset from whatever
has already been fetched, which is how the app can be worked on while a long crawl is still
running.

---

## Deploying

The app is a single Next.js project and deploys to Vercel's free tier as-is.

1. Push the repository to GitHub.
2. Import it at [vercel.com/new](https://vercel.com/new). Framework detection handles the
   build settings.
3. Add three environment variables for **Production, Preview and Development**:
   `COGNODB_URI`, `COGNODB_USER`, `COGNODB_PASSWORD`.
4. Deploy.

Two things worth knowing:

- Seed the database **before** the first deploy. `/` and `/scenes` are statically rendered
  at build time and revalidated on a timer (5 and 15 minutes); building against an empty or
  unreachable database bakes in an empty state until the first revalidation.
- Keep the CognoDB instance running. A paused instance makes the app render its
  "can't reach the graph database" state rather than failing — which is the intended
  behaviour, but not what you want a reviewer to see.

---

## Project structure

```
src/
  app/                     Next.js App Router
    api/                   health · artist search · path finding
    artist/[mbid]/         artist profile, map, analyses
    path/                  two-artist path finder
    scenes/                graph-wide rankings
    recording/[mbid]/      full credits for one recording
    about/                 the data model, in the app
    error.tsx              last-resort boundary
    loading.tsx            route-level skeletons
    not-found.tsx
  components/              ArtistSearch · CollaborationMap · PathFinder · PathChain · ui
  cypher/queries.ts        every Cypher statement, in one reviewable file
  lib/
    db.ts                  driver lifetime, parameterised read/write, health probe
    env.ts                 validated configuration
    errors.ts              error taxonomy + driver-error translation
    services.ts            typed data services; the only caller of cypher/
    safe.ts                load-without-throwing, for per-panel degradation
    types.ts               the shapes the UI works with
data/
  seed-artists.ts          crawl roots
  graph.json               the committed dataset
scripts/
  musicbrainz.ts           rate-limited, disk-cached WS/2 client
  fetch-musicbrainz.ts     the crawler → data/graph.json
  seed.ts                  batched, idempotent loader
  verify.ts                exercises every query against the live database
```

The dependency direction is one-way: `app/` → `lib/services` → `lib/db` → `cypher/`.
Nothing above the service layer imports the driver or writes Cypher.

---

## Engineering notes

**Credentials.** Read from the environment through a single validated module
([`src/lib/env.ts`](src/lib/env.ts)) that throws a named, actionable error when something
is missing rather than failing later as a confusing auth error. `src/lib/db.ts` is imported
only by Server Components, route handlers and CLI scripts, so the password cannot reach the
browser bundle. `.env*` is gitignored.

**Connection lifetime.** The driver holds a connection pool and is created once per
process, cached on `globalThis` so Next's dev-mode module reloading and warm serverless
invocations reuse it. On a c0 instance capped at 200 connections, leaking a pool per reload
exhausts it quickly.

**Graceful failure.** [`src/lib/errors.ts`](src/lib/errors.ts) maps driver failures onto a
small taxonomy — `unavailable`, `unauthorized`, `timeout`, `not_configured`, `not_found` —
by matching both Neo4j `code` strings and Node socket errors on the cause chain. So:

- API routes return the right status with a machine-readable `kind` and a human message.
- Server Components use `load()` to capture failure per panel, so a timed-out analysis
  degrades one card instead of the whole artist page.
- The header carries a live connection indicator, polled slowly.
- `npm run build` succeeds with no database configured at all — every page renders its
  error state. That is not an accident; it is the same code path a paused instance hits.

**Query cost.** Every bounded query says so in its comment. Whole-graph pages are ISR-cached
rather than queried per visit. Search is debounced (220 ms) and in-flight requests are
aborted, so typing a name costs one query rather than eight.

**Name folding.** `Artist.searchName` is the name lowercased and stripped of diacritics,
apostrophes and periods, so `bjork` finds Björk, `beyonce` finds Beyoncé, `dangelo` finds
D'Angelo and `anderson paak` finds Anderson .Paak. The same function
([`src/lib/search-name.ts`](src/lib/search-name.ts)) runs at seed time and at query time, so
the stored form and the typed form cannot drift apart — which is the entire reason it is one
shared module rather than two similar-looking implementations.

**Continuous integration.** [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs two
jobs. `build` type-checks, lints and builds on Node 20 and 22 with **no database configured**,
which makes a green build a regression test for the unreachable-database path. `queries`
brings up Neo4j as a service container, seeds the smoke fixture and runs `npm run verify`,
executing every query the app uses. Compiling proves the TypeScript is well formed; that job
proves the Cypher is.

**Accessibility.** The search combobox is keyboard-operable with `aria-activedescendant`;
the collaboration map exposes each node as a focusable link with a descriptive label and
carries a text alternative for the whole figure; there is a skip link; focus rings are
never removed; `prefers-reduced-motion` is honoured.

---

## Screenshots

**The landing page** — the graph's size, and one search box.

![The Liner Notes landing page, showing the headline "Every record is a room full of people", a search field, and counts of 3,224 artists, 7,840 recordings, 37,323 credits and 192 genres.](docs/screenshot-home.png)

**An artist page** — Thundercat's collaborators, laid out by how tightly they cluster. The
gold lines are his own collaborations; the grey ones are collaborations *between the others*
that he had nothing to do with. That second set is what turns a list into a scene.

![Thundercat's artist page: genre tags, 180 recordings, 272 collaborators, 307 credits, a force-directed collaboration map centred on him, and cards for Flying Lotus, Steven Ellison, Brandon Coleman, Ronald Bruner Jr., Kamasi Washington and Cameron Graves with their roles and shared tracks.](docs/screenshot-artist.png)

**The path finder** — the shortest chain of credits between two artists, narrated hop by hop.

![The path finder showing Kendrick Lamar connected to Björk in two degrees, via mixing engineer Manny Marroquin.](docs/screenshot-path.png)

**Scene bridges** — ranked by how many genres an artist's collaborators span.

![The scene bridges page, ranking artists by the number of distinct genres represented among their direct collaborators.](docs/screenshot-scenes.png)

## Licence and attribution

Application code is MIT. Data is from MusicBrainz — core data CC0, tag data CC BY-NC-SA 3.0.
Liner Notes is not affiliated with MusicBrainz.
