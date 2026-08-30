# Liner Notes

**A collaboration graph for recorded music, backed by [CognoDB](https://console.cognodb.com).**

Liner Notes reads music the way a credits sleeve does — not as albums and artists, but as
the web of performers, producers and engineers who keep turning up on each other's tracks.
Search someone, see the room around them, and trace the shortest chain of real credits
between any two people in the graph.

- **Live demo:** **TODO** — not yet deployed.
- **Screen recording:** **TODO** — not yet recorded.

### A worked example

Ask it how **Kendrick Lamar** connects to **Björk**, and it answers in two degrees:

> **Kendrick Lamar**
> — *collaborated on "Better Off" (2013), and 6 more, with* —
> **Manny Marroquin**
> — *collaborated on "Berghain" (2025) with* —
> **Björk**

A mixing engineer nobody would think to look for is the bridge. Nothing in the source data
says Kendrick and Björk are related; the link is derived from shared credits, and the
evidence for every hop — which record, which year, how many others — comes back in the same
query, which is why the result can narrate itself rather than just report a number.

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

**Nothing in the source data says two people collaborated.** What exists is a *credit*:
a person attached to a recording, with a role. Every question the application answers is
derived from those credits.

That single fact is the whole argument.

#### 1. The central relationship is derived, not given

"Who has Thundercat worked with?" is not a stored row. It is:

```cypher
(a:Artist)-[:PERFORMED_ON|PRODUCED|ENGINEERED]->(:Recording)<-[…]-(b:Artist)
```

In a relational schema this is a self-join of `credits` against itself on `recording_id`.
That much SQL is fine. The problem is what comes next.

> **Where that derivation happens changed, and it is worth being precise about it.**
> The two-hop pattern above is still how a collaboration is *defined*, and it is still
> what the app walks wherever it needs the credits themselves. But the pattern expands
> through `Recording` nodes, which are the high-degree nodes in this model — a cast of
> fifty multiplies every expansion through it. Repeating that per request, at unknown
> depth, on a 0.5 vCPU instance, is what the "Performance" notes below describe failing.
>
> So the derivation now runs **once, at load time**, and its result is stored as a
> `COLLABORATED_WITH` edge between the two artists. This is a materialised view, with the
> trade that implies: it is derived data that must be rebuilt when the source changes.
> The source here is an immutable snapshot loaded by a batch job, so the cost of that
> trade is a re-run of `npm run seed` and nothing else.

#### 2. The interesting questions have unknown depth

"How do these two artists connect?" is the same two-hop step repeated an unknown number of
times. You cannot write it as a fixed join, because you do not know how many joins you need
until you have found the answer. SQL's answer is a recursive CTE with explicit cycle
detection, a depth counter, and a manual shortest-path selection over the result set.

Cypher's answer is the pattern with a `*` on it:

```cypher
MATCH path = shortestPath((a)-[:COLLABORATED_WITH*..4]-(b))
```

One `COLLABORATED_WITH` relationship is one collaboration, so **one relationship is one
degree of separation** and a bound of 4 searches four collaborations deep. Measured over
this dataset, 98.6% of pairs are within four and the graph's diameter is six.

And critically: the traversal returns **the whole path** — every node and every relationship
with its properties — in one round trip. Each edge carries its own evidence (how many
recordings the pair share, and a representative one), which is why the UI can *narrate* the
route — "collaborated on *Better Off* (2013), and 6 more, with…" — instead of just
reporting a number. Reconstructing that from a recursive CTE means a second pass to
re-fetch every hop.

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
"reachable in two steps but not in one". The relational equivalent is a `NOT EXISTS`
correlated subquery repeating the join you just did positively.

One honest footnote, because it cost real debugging time: the natural Cypher for this is
the pattern predicate `NOT (a)-[:COLLABORATED_WITH]-(candidate)`, and on the CognoDB c0
instance that predicate is **not trustworthy** — the identical expression evaluated true
for every artist in one query shape and false for every artist in another, so the analysis
returned no rows at all while reporting success. Both queries now collect the artist's
direct collaborators into a list and test `NOT candidate.mbid IN knownIds`, which is
unambiguous on any engine and bounded by one artist's degree. See the comment on
[`SOLE_CONNECTORS`](src/cypher/queries.ts).

#### 5. Attributes that live on the neighbours, not the node

**Scene bridges** ranks artists by how many distinct genres their *collaborators* span. It
is not asking what someone plays — it is asking how many different rooms they get called
into. A genre column on an `artists` table cannot answer that at any price; it requires
aggregating a property across a traversed neighbourhood.

This is a whole-graph aggregate over an immutable snapshot, so it is computed by the loader
and stored as `Artist.genreSpan` / `Artist.sceneGenres` — the same reasoning as
`COLLABORATED_WITH`. The graph is still what makes the question expressible; the loader is
just a better place than half a vCPU to answer it 3,224 times.

#### What a relational schema would still do better

Worth saying plainly, since it is the other half of the judgement: if the product were
"list every recording released in 1998, paginated, sorted by title", Postgres would win
comfortably. This dataset is small, the writes are a batch load, and the reads are all
neighbourhood-shaped — which is precisely the case where a graph earns its place.

---

## The data model

Three node labels, six relationship types — five loaded from the source data, and one
derived by the loader.

```mermaid
graph LR
  A["<b>:Artist</b><br/>mbid (unique)<br/>name, searchName<br/>type, country, area<br/>beginYear, endYear<br/>isSeed<br/><i>derived:</i> creditCount,<br/>collaboratorCount,<br/>genreSpan, sceneGenres"]
  R["<b>:Recording</b><br/>mbid (unique)<br/>title<br/>year, lengthSec"]
  G["<b>:Genre</b><br/>name (unique)"]

  A -- "PERFORMED_ON<br/>{ role, detail, billing }" --> R
  A -- "PRODUCED<br/>{ role, detail }" --> R
  A -- "ENGINEERED<br/>{ role, detail }" --> R
  A -- "TAGGED_AS { count }" --> G
  A -- "MEMBER_OF<br/>{ beginYear, endYear }" --> A
  A -- "<i>COLLABORATED_WITH (derived)</i><br/>{ sharedCount, viaMbid,<br/>viaTitle, viaYear }" --> A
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

### The derived layer

Everything below is computed by [`scripts/seed.ts`](scripts/seed.ts) from the snapshot
already in memory, written onto the graph, and indexed. None of it is a source fact; all of
it is an answer the loader can give for free and the database cannot give cheaply. The demo
runs on a free `c0` instance — 0.5 burstable vCPU, 256 MB RAM — where the difference is
between a query that answers and one that does not return at all.

| Derived | On | What it is | Replaces, at query time |
| --- | --- | --- | --- |
| `searchName` | `:Artist` | Name lowercased, diacritics stripped | `toLower()` over every artist, per keystroke |
| `creditCount` | `:Artist` | Number of credits | A count over the credit edges |
| `collaboratorCount` | `:Artist` | Distinct collaborators | A two-hop expansion through `:Recording` |
| `genreSpan` | `:Artist` | Distinct genres among collaborators | A two-hop expansion, then a tag expansion per neighbour |
| `sceneGenres` | `:Artist` | Top 8 of those genres, by tag votes | The same, plus a grouped sum |
| `COLLABORATED_WITH` | `:Artist` → `:Artist` | One edge per pair (26,686), with `sharedCount` and a representative recording | The `(a)-->(:Recording)<--(b)` pattern, at every hop of every traversal |

**How pairs are built, and the judgement call in it.** For each recording, every
participant is paired with every other. That is quadratic in the cast, so a crowded record
is the shape that can blow it up — a 200-name compilation is ~20,000 edges asserting that
everyone on it worked with everyone else, which is not what the word means.

Guarding that turned out to be a trap, twice, and the second one is the interesting one.

An early version skipped recordings with more than 40 credits outright. That left **17
artists with no collaboration edge at all** — an empty neighbourhood, unreachable by any
path. A cap that manufactures false "not connected" answers costs more than it saves.

The fix for that was to *reduce* crowded recordings to a star around the billed lead rather
than drop them. Cheap, linear, and — on this data — **wrong**. Checking what the crowded
recordings actually are settles it: all ten with more than 40 credits come from a single
album, Kamasi Washington's *Heaven and Earth* (2018), with 34–40 instrumentalists and a
13–15 voice choir. That is a large ensemble playing one session, not a compilation. The
horn section really did work with the rhythm section, and pairing them is the *correct*
answer, not an inflated one. The star reduction cost Thundercat 25 genuine collaborators to
save ~1,300 edges — 5% of the graph.

So the threshold sits at **64**, above this snapshot's largest cast (55): a backstop for a
future crawl, not a rule that fires on data we have measured. Above it a record is still
reduced to a star rather than dropped, on the reasoning that at that size a compilation is
likelier than an orchestra and a star still beats losing the record. Where a snapshot has
no billed lead, the most-credited participant stands in, so connectivity never depends on
well-formed data.

The result: **26,686 collaboration edges, 0 recordings reduced, and 3,224 of 3,224 artists
with at least one collaborator.** `npm run seed -- --dry-run` prints all three without
writing anything — and works with no database configured at all.

The general lesson, since it is the one that cost the most time here: *a rule that discards
data needs to be checked against the data it discards.* Both guards looked reasonable in
the abstract; both were wrong, and reading the ten affected rows was what showed it.

**Indexes created by the loader** ([`SCHEMA_STATEMENTS`](scripts/seed.ts)):

```cypher
CREATE CONSTRAINT artist_mbid    FOR (a:Artist)    REQUIRE a.mbid IS UNIQUE
CREATE CONSTRAINT recording_mbid FOR (r:Recording) REQUIRE r.mbid IS UNIQUE
CREATE CONSTRAINT genre_name     FOR (g:Genre)     REQUIRE g.name IS UNIQUE
CREATE INDEX artist_search_name        FOR (a:Artist) ON (a.searchName)
CREATE INDEX artist_credit_count       FOR (a:Artist) ON (a.creditCount)
CREATE INDEX artist_collaborator_count FOR (a:Artist) ON (a.collaboratorCount)
CREATE INDEX artist_genre_span         FOR (a:Artist) ON (a.genreSpan)
```

The constraints double as the `mbid` indexes every query starts from. The last two back the
whole-graph rankings on `/scenes`, which are now index scans rather than traversals.

---

## The queries

All of them live in one file — [`src/cypher/queries.ts`](src/cypher/queries.ts) — as
parameterised `const` strings. **No query in this codebase is built by concatenating
values.** Everything that varies at runtime arrives through the driver's parameter map.

<details>
<summary><b>Shortest collaboration path</b> — the flagship multi-hop traversal</summary>

```cypher
MATCH (a:Artist {mbid: $fromMbid}), (b:Artist {mbid: $toMbid})
MATCH path = shortestPath((a)-[:COLLABORATED_WITH*..4]-(b))
RETURN
  [n IN nodes(path) | { mbid: n.mbid, name: n.name }] AS nodes,
  [r IN relationships(path) | { sharedCount: r.sharedCount, viaMbid: r.viaMbid,
                                viaTitle: r.viaTitle, viaYear: r.viaYear,
                                fromMbid: startNode(r).mbid, toMbid: endNode(r).mbid }] AS edges,
  length(path) AS degrees
```

**One `COLLABORATED_WITH` relationship is one degree of separation.** Every node on the path
is an artist; the recording that justifies each step travels on the edge rather than
appearing as a node of its own. `length(path)` is therefore the answer directly — there is
no hop-to-degree arithmetic.

Three implementation notes worth knowing:

- **The depth bound cannot be a parameter.** `*..$max` is not valid Cypher — the bound is
  part of the pattern, not a value. So the supported depths (**2, 3, 4, 5**) exist as four
  pre-built constants and the API validates the request against that closed set before
  selecting one. No request data ever reaches query text. `PATH_DEPTHS` and
  `DEFAULT_PATH_DEPTH` are exported from
  [`src/cypher/queries.ts`](src/cypher/queries.ts) and are the single source of truth: the
  API validates against them and the path finder builds its dropdown from them, so the
  client cannot default to a depth the server rejects.
- **Why the default is 4.** Measured over this dataset, cumulative reachability is 18.8% at
  two degrees, 73.6% at three, **98.6% at four** and 100% at five. On this instance
  `shortestPath` costs roughly what its bound implies regardless of where the answer sits
  (~0.8s at `*..2`, ~3.3s at `*..4`), so probing shallow first would cost more than it
  saves for the 81% of pairs that are not within two.
- **`shortestPath` is a Neo4j extension, not openCypher core.** The app does not assume
  CognoDB has it: the first path request probes, and if the construct is rejected the
  service falls back to fixed-length pattern matching at each depth in ascending order —
  which still returns a genuinely shortest path. A fixed-length match has no path
  deduplication, so its cost grows exponentially where `shortestPath`'s does not; measured
  here, depths 1 and 2 answer in about a second and depth 3 exceeds the read budget. A
  timeout in the fallback is therefore reported as the engine capability limit it is,
  rather than as a false "no path". The capability answer is cached for the life of the
  process. See `findCollaborationPath` in [`src/lib/services.ts`](src/lib/services.ts).

</details>

<details>
<summary><b>Sole connectors</b> — cut vertices in an artist's local network</summary>

```cypher
MATCH (a:Artist { mbid: $mbid })-[c:COLLABORATED_WITH]-(direct:Artist)
WITH direct, c.sharedCount AS closeness
ORDER BY closeness DESC, direct.name ASC
WITH collect(direct.mbid) AS knownIds, collect(direct) AS ranked
WITH knownIds, ranked[..$viaLimit] AS vias
UNWIND vias AS via
MATCH (via)-[:COLLABORATED_WITH]-(far:Artist)
WHERE far.mbid <> $mbid AND NOT far.mbid IN knownIds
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

Written against the raw credit graph this query could not finish inside the read budget: a
degree cost two traversals *through a `:Recording` node*, and recordings are the
high-degree nodes here, so the second-degree expansion from a hub re-walked casts of up to
55 people. Reading `COLLABORATED_WITH` makes a degree exactly one traversal. The anti-join
is a list membership test rather than a pattern predicate, for the portability reason
described above.

</details>

<details>
<summary><b>Near misses</b> — a negative pattern</summary>

Artists two degrees away who have never shared a credit, ranked by mutual collaborators.
The same shape as sole connectors: expand one degree from each of the artist's closest
collaborators, then keep only candidates that are *not* in the artist's own collaborator
list. The interesting predicate is the negative one — "reachable in two steps, but not in
one".

</details>

<details>
<summary><b>Scene bridges</b> — aggregating a property across the neighbourhood</summary>

Ranks artists by how many distinct genres are represented among their direct
collaborators. Genre lives on the *neighbours*, so this measures reach rather than
self-description.

```cypher
MATCH (a:Artist)
WHERE a.genreSpan >= $minGenreSpan AND a.collaboratorCount >= $minCollaborators
RETURN a { … }, a.collaboratorCount AS peerCount, a.genreSpan AS genreSpan,
       a.sceneGenres[..8] AS genres
ORDER BY a.genreSpan DESC, a.collaboratorCount DESC, a.name ASC
LIMIT $limit
```

There is no traversal left in it. The previous version scanned every sufficiently-credited
artist, expanded each one's neighbourhood through `:Recording`, expanded every neighbour
again to its genre tags and summed tag votes — per request, for an answer that only changes
when the database is re-seeded. On the c0 instance it did not return. `genreSpan` and
`sceneGenres` are the same numbers, summed over the same tags in the same order, computed
once by the loader; what is left here is an indexed range scan and a sort.

`MOST_CONNECTED` moved for the same reason and reads `a.collaboratorCount` directly.

</details>

<details>
<summary><b>Collaborators, neighbourhood, search, stats</b></summary>

- `ARTIST_COLLABORATORS` — the one place that deliberately still walks the raw credit
  graph, because it is the one place that needs what only the raw graph has: *which*
  tracks, and in *which* roles. `COLLABORATED_WITH` carries a count and one representative
  recording — enough to draw a map or narrate a path, not enough to list a working
  relationship. Anchored to a single artist the two-hop expansion is cheap (~1.3s here); it
  was the unanchored and second-degree versions of the pattern that had to move.
- `NEIGHBOURHOOD_RING` + `NEIGHBOURHOOD_LINKS` — the force-directed map, over
  `COLLABORATED_WITH`. The second query finds the edges *between* ring members, which is
  what makes the picture worth drawing; it is kept separate so an artist whose
  collaborators have never met still gets a ring instead of an empty result. It is written
  as `UNWIND $mbids AS leftId` + an exact-match pattern rather than the more natural
  `WHERE left.mbid IN $mbids`, because the planner on this instance scanned for the `IN`
  form where Neo4j seeks — one index seek per id leaves no room for that choice.
- `MODEL_HEALTH` — counts the derived layer, so `npm run verify` fails loudly on a database
  seeded by an older loader instead of rendering empty pages.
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
38,624 credits** across 362 genres, plus 236 band memberships — from which the loader
derives a further **26,686 `COLLABORATED_WITH` edges**. Small enough for the free tier's
1 GB disk with room to spare, and dense enough that the traversals have something to find:
the collaboration graph has an average degree of ~16.6 and a diameter of 6, and 98.6% of
pairs are within four degrees of each other.

On a local Neo4j container every query here answers in milliseconds. On the free `c0`
instance the demo actually runs on, the page queries answer in roughly 0.7–3.2 s and the
multi-hop path search in ~3.5–4.2 s — see the performance table in
[Engineering notes](#engineering-notes) for what it took to get there, and for what did not
survive the move unchanged.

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
npm run seed -- --dry-run   # derive everything, write nothing, print the numbers
npm run seed                # loads data/graph.json into your instance
npm run verify              # runs every query against the live database and prints results
```

**Seeding is non-destructive.** Every statement is a `MERGE`, so a re-run updates
properties and edges in place rather than duplicating them, and it is the correct way to
migrate an instance loaded by an older version of the loader. Only
`npm run seed -- --reset` deletes anything — it wipes the database first.

The corollary is worth stating, because it is easy to be caught by: **`MERGE` adds and
updates, but never removes.** An instance that has been seeded from more than one snapshot
keeps the union of them, so a row deleted from `data/graph.json` — or an edge a tightened
derivation rule no longer produces — survives until the next `--reset`. If the numbers
`npm run verify` reports do not match what `--dry-run` derived, that gap is what you are
looking at, and `--reset` is the fix.

`--dry-run` derives the whole layer in memory and reports it without connecting for writes.
It is worth running first, because the derived layer is where a seeding mistake hides: a
pairing rule that silently isolates artists looks identical to a healthy run until the app
renders empty. A good run reports every artist as having at least one collaborator:

```
Derived: 26,686 collaboration pairs (0 recording(s) over 64 credits reduced to a star around the billed lead)
         3224/3224 artists have at least one collaborator
```

`npm run verify` then checks the same thing against the live database — that
`COLLABORATED_WITH` edges exist, that every artist has a non-zero `collaboratorCount`, that
a known-connected pair produces a path whose degree count equals its edge count, and that
every query returns inside its latency allowance.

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
    credit-phrases.ts      turns credits and collaborations into English
    search-name.ts         name folding, shared by the seed and the query
    types.ts               the shapes the UI works with
data/
  seed-artists.ts          crawl roots
  graph.json               the committed dataset
scripts/
  musicbrainz.ts           rate-limited, disk-cached WS/2 client
  fetch-musicbrainz.ts     the crawler → data/graph.json
  seed.ts                  batched, idempotent loader; derives the collaboration layer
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

**Performance, and what a managed free tier actually taught us.** The app was written
against a local Neo4j container where every query answered in milliseconds, and several of
them did not survive the move to a 0.5 vCPU managed instance. The fixes were not tuning;
they were changes of approach, and each is recorded next to the query it applies to:

| Query | Before | After |
| --- | --- | --- |
| `SCENE_BRIDGES` | did not return | 1,422 ms |
| `SOLE_CONNECTORS` | did not return | 759 ms |
| `NEAR_MISSES` | did not return | 880 ms |
| `MOST_CONNECTED` | 8,988 ms (budget 9,000) | 858 ms |
| `NEIGHBOURHOOD_RING` + `LINKS` | empty / >1 h for the `IN` form | 3,223 ms |
| shortest path, depth 4 | n/a (old model: depth 8) | 4,172 ms |

Three findings generalise beyond this project:

- **A whole-graph aggregate over immutable data does not belong in a request.** Four of the
  six rows above are that mistake. The loader has the whole snapshot in memory and a real
  CPU; the query engine has neither.
- **A timeout the server ignores protects nobody.** `transactionConfig.timeout` asks the
  server to abandon a slow query, and on this instance a query that requested 9 seconds was
  observed running for over an hour and then succeeding. `readQuery` in
  [`src/lib/db.ts`](src/lib/db.ts) therefore enforces its own client-side deadline and
  releases the session in the background rather than blocking on a close that would wait
  exactly as long as it just refused to.
- **Test the negative predicate, not just the positive one.** `NOT (a)-[:R]-(b)` evaluated
  inconsistently here and turned two analyses into silent empty results — the worst failure
  mode available, because it reports success. `npm run verify` now asserts on content, not
  just on the absence of an exception.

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

> **TODO — the counts in this capture are stale** (it shows 37,323 credits and 192 genres;
> the current snapshot has 38,605 and 362). Re-capture before publishing.

![The Liner Notes landing page, showing the headline "Every record is a room full of people", a search field, and counts of 3,224 artists, 7,840 recordings, 37,323 credits and 192 genres.](docs/screenshot-home.png)

**An artist page** — Thundercat's collaborators, laid out by how tightly they cluster. The
gold lines are his own collaborations; the grey ones are collaborations *between the others*
that he had nothing to do with. That second set is what turns a list into a scene.

![Thundercat's artist page: genre tags, 180 recordings, 272 collaborators, 307 credits, a force-directed collaboration map centred on him, and cards for Flying Lotus, Steven Ellison, Brandon Coleman, Ronald Bruner Jr., Kamasi Washington and Cameron Graves with their roles and shared tracks.](docs/screenshot-artist.png)

**The path finder** — the shortest chain of collaborations between two artists, narrated
step by step.

> **TODO — this screenshot predates the collaboration model.** The path it shows is still
> correct (Kendrick Lamar to Björk in two degrees, via Manny Marroquin), but the per-step
> wording and the depth dropdown have both changed. Re-capture before publishing.

![The path finder showing Kendrick Lamar connected to Björk in two degrees, via mixing engineer Manny Marroquin.](docs/screenshot-path.png)

**Scene bridges** — ranked by how many genres an artist's collaborators span.

![The scene bridges page, ranking artists by the number of distinct genres represented among their direct collaborators.](docs/screenshot-scenes.png)

## Licence and attribution

Application code is MIT. Data is from MusicBrainz — core data CC0, tag data CC BY-NC-SA 3.0.
Liner Notes is not affiliated with MusicBrainz.
