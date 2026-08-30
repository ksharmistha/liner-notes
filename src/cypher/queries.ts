/**
 * Every Cypher statement the application runs.
 *
 * They live together, away from the route handlers, for three reasons:
 *
 *  - **Reviewability.** The queries are the interesting part of a graph app.
 *    Having them in one file means you can read the whole data access surface
 *    without opening the UI.
 *  - **Parameterisation.** These are `const` strings. No caller builds a query
 *    by concatenation — every runtime value arrives through the driver's
 *    parameter map, so a search box cannot inject Cypher and the server can
 *    reuse its query plan.
 *  - **Cost control.** The demo runs on a CognoDB free (c0) instance:
 *    0.5 vCPU, 256 MB RAM. Several queries below are deliberately bounded
 *    (an intermediate `LIMIT`, a minimum-degree filter) and each place where
 *    that trades exactness for latency is called out in its comment.
 */

/**
 * The three ways an artist can be attached to a recording.
 *
 * Traversals that mean "was involved with" list all three. This is a build-time
 * constant spliced into query text, never anything derived from a request.
 */
const CREDIT = ":PERFORMED_ON|PRODUCED|ENGINEERED";

/** The projection used wherever an artist is returned to the client. */
const ARTIST_FIELDS = `{
    mbid: %s.mbid,
    name: %s.name,
    type: %s.type,
    country: %s.country,
    disambiguation: %s.disambiguation,
    beginYear: %s.beginYear,
    endYear: %s.endYear,
    creditCount: %s.creditCount
  }`;

/** Expands the artist projection for a given binding name. */
const artist = (binding: string) => ARTIST_FIELDS.replaceAll("%s", binding);

// ---------------------------------------------------------------------------
// Search and lookup
// ---------------------------------------------------------------------------

/**
 * Type-ahead artist search.
 *
 * Matches on a lowercased copy of the name (`searchName`, written at seed
 * time) so the comparison is case-insensitive without calling `toLower` on
 * every stored name at query time. Exact and prefix matches sort ahead of
 * substring matches, then by how much of the graph the artist touches — which
 * is what makes the first suggestion usually the one you meant.
 */
export const SEARCH_ARTISTS = `
MATCH (a:Artist)
WHERE a.searchName CONTAINS $term
RETURN
  ${artist("a")} AS artist,
  CASE
    WHEN a.searchName = $term THEN 0
    WHEN a.searchName STARTS WITH $term THEN 1
    ELSE 2
  END AS rank
ORDER BY rank ASC, a.creditCount DESC, a.name ASC
LIMIT $limit
`;

/**
 * Full profile for one artist: identity, genres and headline counts.
 *
 * `collaboratorCount` is read from the stored property rather than counted by
 * expanding `(a)-->(:Recording)<--(peer)`. Beyond being cheaper, this is the
 * only way the number can agree with the rest of the page: the collaboration
 * map, the path finder and the two analyses all traverse `COLLABORATED_WITH`,
 * so a headline figure derived from the raw credit graph would quietly
 * disagree with the ring drawn underneath it.
 */
export const ARTIST_PROFILE = `
MATCH (a:Artist {mbid: $mbid})
OPTIONAL MATCH (a)-[tag:TAGGED_AS]->(g:Genre)
WITH a, g, tag
ORDER BY tag.count DESC
WITH a, collect(g.name)[..8] AS genres
OPTIONAL MATCH (a)-[${CREDIT}]->(rec:Recording)
RETURN
  ${artist("a")} AS artist,
  genres,
  count(DISTINCT rec) AS recordingCount,
  coalesce(a.collaboratorCount, 0) AS collaboratorCount
`;

/**
 * Band membership in both directions: the groups this artist belongs to, and
 * (when the artist *is* a group) who has been in it.
 *
 * `MEMBER_OF` is the one relationship in the model that connects two artists
 * directly rather than through a recording, which is what lets the UI say
 * "Thom Yorke -> Radiohead" without inventing a track that does not exist.
 */
export const ARTIST_MEMBERSHIPS = `
MATCH (a:Artist {mbid: $mbid})
OPTIONAL MATCH (a)-[m:MEMBER_OF]->(band:Artist)
WITH a, [x IN collect({ artist: ${artist("band")}, beginYear: m.beginYear, endYear: m.endYear })
         WHERE x.artist.mbid IS NOT NULL] AS partOf
OPTIONAL MATCH (person:Artist)-[m2:MEMBER_OF]->(a)
RETURN
  partOf,
  [x IN collect({ artist: ${artist("person")}, beginYear: m2.beginYear, endYear: m2.endYear })
   WHERE x.artist.mbid IS NOT NULL] AS members
`;

/**
 * Everyone credited on one recording, with what each of them did.
 *
 * `type(credit)` returns the relationship type, so a single traversal returns
 * performers, producers and engineers already separated by kind — no union of
 * three tables, no discriminator column.
 */
export const RECORDING_CREDITS = `
MATCH (rec:Recording {mbid: $mbid})<-[credit${CREDIT}]-(a:Artist)
RETURN
  { mbid: rec.mbid, title: rec.title, year: rec.year, lengthSec: rec.lengthSec } AS recording,
  collect({
    artist: ${artist("a")},
    kind: type(credit),
    role: credit.role,
    detail: credit.detail,
    billing: credit.billing
  }) AS credits
`;

// ---------------------------------------------------------------------------
// One degree out
// ---------------------------------------------------------------------------

/**
 * Direct collaborators: everyone who has a credit on a recording this artist
 * also has a credit on.
 *
 * This is the one place that deliberately still walks the raw credit graph
 * rather than the materialised `COLLABORATED_WITH` edge, because it is the one
 * place that needs what only the raw graph has: *which* tracks, and in *which*
 * roles. The materialised edge carries a count and a single representative
 * recording — enough to draw a map or narrate a path, not enough to list a
 * working relationship. Anchored to one artist the two-hop expansion is cheap
 * (measured ~1.5s on the c0 instance); it is the *unanchored* and
 * second-degree versions of this pattern that could not finish, and those are
 * the ones that moved.
 */
export const ARTIST_COLLABORATORS = `
MATCH (a:Artist {mbid: $mbid})-[mine${CREDIT}]->(rec:Recording)<-[theirs${CREDIT}]-(other:Artist)
WHERE other.mbid <> $mbid
WITH other, rec, collect(DISTINCT theirs.role) AS theirRoles, collect(DISTINCT mine.role) AS myRoles
ORDER BY rec.year DESC
WITH
  other,
  count(DISTINCT rec) AS sharedCount,
  collect({ mbid: rec.mbid, title: rec.title, year: rec.year })[..4] AS sharedExamples,
  reduce(acc = [], r IN collect(theirRoles) | acc + r) AS rolesRaw
RETURN
  ${artist("other")} AS artist,
  sharedCount,
  sharedExamples,
  [r IN rolesRaw WHERE r IS NOT NULL][..6] AS roles
ORDER BY sharedCount DESC, other.name ASC
LIMIT $limit
`;


// ---------------------------------------------------------------------------
// The collaboration map
// ---------------------------------------------------------------------------

/**
 * The inner ring of the collaboration map: the artist's strongest direct
 * collaborators, ordered by how many recordings they share.
 *
 * The self-exclusion is belt-and-braces. `addPair` in the seed script cannot
 * emit a self-loop, but `getNeighbourhood` prepends the centre to the id list
 * it hands to `NEIGHBOURHOOD_LINKS`, so a stray self-edge would put the artist
 * in their own ring twice rather than failing visibly. One indexed comparison
 * is cheaper than relying on an invariant enforced in another file.
 */
export const NEIGHBOURHOOD_RING = `
MATCH (a:Artist { mbid: $mbid })-[c:COLLABORATED_WITH]-(peer:Artist)
WHERE peer.mbid <> $mbid
RETURN ${artist("peer")} AS artist, c.sharedCount AS weight
ORDER BY weight DESC, peer.name ASC
LIMIT $limit
`;

/**
 * The edges *between* the ring members.
 *
 * This is the half that makes the map worth drawing. A star is a list with
 * extra steps; the triangles are what show you a scene.
 *
 * Kept as its own query rather than folded into the ring query so that an
 * artist whose collaborators have never met still returns a ring instead of an
 * empty result.
 *
 * Written as `UNWIND` over the ids rather than the more natural
 * `WHERE left.mbid IN $mbids`, because the two are not equivalent in practice.
 * Neo4j's planner turns the `IN` into an index seek; CognoDB's, measured on a
 * c0 instance, scanned instead, and the same query took over an hour there
 * against milliseconds locally. `UNWIND` with an exact-match pattern leaves no
 * room for that choice: one index seek per id, on any engine.
 */
export const NEIGHBOURHOOD_LINKS = `
UNWIND $mbids AS leftId
MATCH (left:Artist { mbid: leftId })-[c:COLLABORATED_WITH]-(right:Artist)
WHERE right.mbid IN $mbids AND leftId < right.mbid
RETURN leftId AS source, right.mbid AS target, c.sharedCount AS weight
`;

// ---------------------------------------------------------------------------
// Multi-hop: the shortest chain of credits between two artists
// ---------------------------------------------------------------------------

/**
 * The flagship traversal.
 *
 * Finds the shortest chain of collaborations between two artists by walking
 * the materialised `COLLABORATED_WITH` edge. One relationship is one degree of
 * separation, so a depth of 5 searches five collaborations deep — under the
 * old Artist -> Recording <- Artist pattern the same reach cost ten
 * relationships and an expansion the c0 instance could not finish.
 *
 * The depth bound has to be a literal in Cypher — it is part of the pattern,
 * not a value — so the supported bounds live in `PATH_QUERIES` below and a
 * caller selects one by validated number. No request data is ever spliced
 * into query text; the two artists arrive as `$fromMbid` and `$toMbid`.
 *
 * Returning the whole path (nodes *and* relationships) in one round trip is
 * what lets the UI narrate the route — "collaborated with X on this record,
 * who in turn worked with Y on that one" — rather than just reporting a
 * number. Each edge carries its own evidence (`sharedCount` and a
 * representative recording), so narration needs no second query.
 */
function shortestPathQuery(maxDepth: number): string {
  return `
MATCH (a:Artist {mbid: $fromMbid}), (b:Artist {mbid: $toMbid})
MATCH path = shortestPath((a)-[:COLLABORATED_WITH*..${maxDepth}]-(b))
RETURN
  [n IN nodes(path) | { mbid: n.mbid, name: n.name }] AS nodes,
  [r IN relationships(path) | {
    sharedCount: r.sharedCount,
    viaMbid: r.viaMbid,
    viaTitle: r.viaTitle,
    viaYear: r.viaYear,
    fromMbid: startNode(r).mbid,
    toMbid: endNode(r).mbid
  }] AS edges,
  length(path) AS degrees
`;
}

/**
 * Supported search depths, in collaborations (= degrees of separation).
 *
 * The bound is part of the Cypher pattern rather than a parameter, so each
 * supported depth exists as its own pre-built query below and a caller selects
 * one by validated number. This array is the single source of truth: the API
 * route validates against it and the path finder builds its dropdown from it,
 * so the two cannot drift apart.
 */
export const PATH_DEPTHS = [2, 3, 4, 5] as const;
export type PathDepth = (typeof PATH_DEPTHS)[number];

/**
 * The depth used when a caller does not ask for one.
 *
 * Four collaborations is deep enough to connect most pairs in a graph this
 * size while staying well inside the read budget, and it is by construction a
 * member of `PATH_DEPTHS`, so the default can never be a value the validator
 * rejects — which is exactly how the previous default of 8 became a 400 on
 * every first search.
 */
export const DEFAULT_PATH_DEPTH: PathDepth = 4;

export const PATH_QUERIES: Record<PathDepth, string> = {
  2: shortestPathQuery(2),
  3: shortestPathQuery(3),
  4: shortestPathQuery(4),
  5: shortestPathQuery(5),
};

/**
 * Fallback used when `shortestPath` is unavailable.
 *
 * CognoDB implements openCypher, and `shortestPath` is a Neo4j extension
 * rather than part of the openCypher core, so the app probes for it once and
 * degrades to this if it is missing: a fixed-length pattern match at each depth
 * in turn, stopping at the first that returns a row. Trying depths in ascending
 * order still yields a genuinely shortest path, and `LIMIT 1` keeps the engine
 * from enumerating an exponential number of walks.
 *
 * Depth 1 is included and is not a degenerate case: two artists who have
 * shared a credit are one collaboration apart, which the old two-relationship
 * model could only express as a depth of 2.
 */
function fixedDepthPathQuery(depth: number): string {
  return `
MATCH path = (a:Artist {mbid: $fromMbid})-[:COLLABORATED_WITH*${depth}..${depth}]-(b:Artist {mbid: $toMbid})
RETURN
  [n IN nodes(path) | { mbid: n.mbid, name: n.name }] AS nodes,
  [r IN relationships(path) | {
    sharedCount: r.sharedCount,
    viaMbid: r.viaMbid,
    viaTitle: r.viaTitle,
    viaYear: r.viaYear,
    fromMbid: startNode(r).mbid,
    toMbid: endNode(r).mbid
  }] AS edges,
  length(path) AS degrees
LIMIT 1
`;
}

export const FIXED_DEPTH_PATH_QUERIES: Record<number, string> = {
  1: fixedDepthPathQuery(1),
  2: fixedDepthPathQuery(2),
  3: fixedDepthPathQuery(3),
  4: fixedDepthPathQuery(4),
  5: fixedDepthPathQuery(5),
};

// ---------------------------------------------------------------------------
// Queries a relational schema would find awkward
// ---------------------------------------------------------------------------

/**
 * Sole connectors — the people who are an artist's *only* route to part of
 * their extended network.
 *
 * For every artist two degrees away, this asks how many different first-degree
 * collaborators lead to them. Where the answer is exactly one, that one person
 * is a cut vertex for that corner of the graph: remove them and the connection
 * disappears entirely.
 *
 * This is the query that is genuinely painful without a graph. In SQL you need
 * a recursive CTE to reach the second degree, an anti-join against the first
 * degree to exclude people already known directly, a grouped count over the
 * *intermediate* node, and a `HAVING COUNT(DISTINCT via) = 1` on top — all
 * over a self-join of a credits table against itself twice. Here the shape of
 * the question and the shape of the query are the same thing.
 *
 * **Why this reads `COLLABORATED_WITH`.** Written against the raw credit graph
 * a degree costs two traversals *through a Recording node*, and recordings are
 * the high-degree nodes in this model — expanding the second degree from a hub
 * artist re-walked casts of up to 55 people, tens of thousands of paths, and
 * on the c0 instance the query did not return inside 9 seconds. Reading the
 * materialised edge makes a degree exactly one traversal and removes the
 * Recording fan-out entirely; the `NOT (a)-[:COLLABORATED_WITH]-(far)`
 * anti-join becomes a single edge existence check rather than a re-derivation
 * of the whole two-hop pattern.
 *
 * Still bounded to the artist's `$viaLimit` closest collaborators: the answer
 * barely moves past the first couple of dozen, and the bound is what keeps the
 * cost proportional to the ranking rather than to the hub's full degree.
 *
 * **Why the anti-join is a list membership test and not `NOT (a)-[…]-(far)`.**
 * The pattern-predicate form is the natural way to write "and they have not
 * worked together", and on this CognoDB instance it is not trustworthy: the
 * identical predicate evaluated true for every artist in one query shape and
 * false for every artist in another, so the analysis returned *no rows at all*
 * while reporting success. Collecting the artist's direct collaborators into
 * `knownIds` and testing `NOT far.mbid IN knownIds` is unambiguous on any
 * engine, and the list is bounded by one artist's degree — a few hundred ids
 * at most. It is also strictly more correct than what it replaces, which only
 * excluded the `$viaLimit` collaborators it had already ranked.
 */
export const SOLE_CONNECTORS = `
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
WITH routes[0] AS connector, collect(far) AS unlocked
RETURN
  ${artist("connector")} AS artist,
  size(unlocked) AS unlockedCount,
  [x IN unlocked[..6] | { mbid: x.mbid, name: x.name }] AS examples
ORDER BY unlockedCount DESC, connector.name ASC
LIMIT $limit
`;

/**
 * Near misses — artists two degrees away who have never shared a credit with
 * this one, ranked by how many collaborators they have in common.
 *
 * The interesting predicate is the negative one: "reachable in two steps, but
 * not in one". Same list anti-join as `SOLE_CONNECTORS`, and the same reason.
 */
export const NEAR_MISSES = `
MATCH (a:Artist { mbid: $mbid })-[c:COLLABORATED_WITH]-(direct:Artist)
WITH direct, c.sharedCount AS closeness
ORDER BY closeness DESC, direct.name ASC
WITH collect(direct.mbid) AS knownIds, collect(direct) AS ranked
WITH knownIds, ranked[..$viaLimit] AS vias
UNWIND vias AS via
MATCH (via)-[:COLLABORATED_WITH]-(candidate:Artist)
WHERE candidate.mbid <> $mbid AND NOT candidate.mbid IN knownIds
WITH candidate, collect(DISTINCT via) AS mutuals
RETURN
  ${artist("candidate")} AS artist,
  size(mutuals) AS mutualCount,
  [x IN mutuals[..5] | { mbid: x.mbid, name: x.name }] AS mutuals
ORDER BY mutualCount DESC, candidate.creditCount DESC, candidate.name ASC
LIMIT $limit
`;

/**
 * Scene bridges, across the whole graph: the artists whose collaborators span
 * the widest range of genres.
 *
 * Genre lives on the *collaborators*, not on the artist, so this measures
 * something a genre column on an artists table could never tell you — not
 * "what does this person play?" but "how many different rooms do they get
 * called into?".
 *
 * **This is a whole-graph aggregate, so it is not computed at query time.**
 * The previous version scanned every sufficiently-credited artist, expanded
 * each one's neighbourhood through Recording nodes, expanded every neighbour
 * again to its genre tags, and summed tag votes — per request, for an answer
 * that only changes when the database is re-seeded. On the c0 instance it did
 * not return.
 *
 * `genreSpan` and `sceneGenres` are now computed once by the seed script, from
 * the snapshot already in memory, and stored on the artist. What is left here
 * is an indexed range scan and a sort: no traversal at all. The ranking is the
 * same ranking — the votes are summed over the same tags, in the same order —
 * it is simply summed on the loader's machine instead of half a vCPU's.
 */
export const SCENE_BRIDGES = `
MATCH (a:Artist)
WHERE a.genreSpan >= $minGenreSpan AND a.collaboratorCount >= $minCollaborators
RETURN
  ${artist("a")} AS artist,
  a.collaboratorCount AS peerCount,
  a.genreSpan AS genreSpan,
  a.sceneGenres[..8] AS genres
ORDER BY a.genreSpan DESC, a.collaboratorCount DESC, a.name ASC
LIMIT $limit
`;

/**
 * The busiest people in the graph, by distinct collaborators rather than by
 * track count — a session drummer on one long album should not outrank someone
 * who has worked with fifty different artists.
 *
 * Was the same shape as the old `SCENE_BRIDGES`: scan the artists, expand each
 * through Recording nodes, `count(DISTINCT peer)`. It technically returned,
 * but at ~9.0s against a 9.0s budget it was one busy moment away from failing,
 * which is not a passing query.
 *
 * `collaboratorCount` is the same number, materialised at seed time and
 * indexed, so this is now a range scan over an index with the ordering it is
 * already sorted by — no expansion, and no large intermediate result set to
 * sort.
 */
export const MOST_CONNECTED = `
MATCH (a:Artist)
WHERE a.collaboratorCount >= $minCollaborators
RETURN ${artist("a")} AS artist, a.collaboratorCount AS collaboratorCount
ORDER BY a.collaboratorCount DESC, a.name ASC
LIMIT $limit
`;

// ---------------------------------------------------------------------------
// Housekeeping
// ---------------------------------------------------------------------------

/**
 * Integrity of the derived layer, for `npm run verify`.
 *
 * The failure this exists to catch is the silent one: an application seeded
 * against an older loader has every node and every credit in place and looks
 * healthy, but no `COLLABORATED_WITH` edges — so the map renders empty and the
 * path finder reports "not connected" for every pair rather than erroring.
 * Counting the derived layer directly turns that into a loud failure.
 *
 * `OPTIONAL MATCH` on purpose: when there are no collaboration edges at all,
 * this must return a row saying zero rather than returning no rows.
 */
export const MODEL_HEALTH = `
MATCH (a:Artist)
WITH
  count(a) AS artists,
  sum(CASE WHEN coalesce(a.collaboratorCount, 0) > 0 THEN 1 ELSE 0 END) AS linkedArtists,
  sum(CASE WHEN coalesce(a.genreSpan, 0) > 0 THEN 1 ELSE 0 END) AS scenedArtists
OPTIONAL MATCH ()-[c:COLLABORATED_WITH]->()
RETURN artists, linkedArtists, scenedArtists, count(c) AS collaborationEdges
`;

/** Node and relationship counts for the landing page. */
export const GRAPH_STATS = `
MATCH (a:Artist) WITH count(a) AS artists
MATCH (r:Recording) WITH artists, count(r) AS recordings
MATCH (g:Genre) WITH artists, recordings, count(g) AS genres
MATCH ()-[c${CREDIT}]->() WITH artists, recordings, genres, count(c) AS credits
RETURN artists, recordings, genres, credits
`;

/** A handful of well-connected artists to offer as starting points. */
export const FEATURED_ARTISTS = `
MATCH (a:Artist)
WHERE a.isSeed = true
RETURN ${artist("a")} AS artist
ORDER BY a.creditCount DESC, a.name ASC
LIMIT $limit
`;
