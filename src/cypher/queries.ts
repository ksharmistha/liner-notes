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

/** Artist -> Recording <- Artist. One "degree of separation" is these two hops. */
const COLLAB = `-[${CREDIT}]->(:Recording)<-[${CREDIT}]-`;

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

/** Full profile for one artist: identity, genres and headline counts. */
export const ARTIST_PROFILE = `
MATCH (a:Artist {mbid: $mbid})
OPTIONAL MATCH (a)-[tag:TAGGED_AS]->(g:Genre)
WITH a, g, tag
ORDER BY tag.count DESC
WITH a, collect(g.name)[..8] AS genres
OPTIONAL MATCH (a)-[${CREDIT}]->(rec:Recording)
WITH a, genres, count(DISTINCT rec) AS recordingCount
OPTIONAL MATCH (a)${COLLAB}(peer:Artist)
WHERE peer.mbid <> $mbid
RETURN
  ${artist("a")} AS artist,
  genres,
  recordingCount,
  count(DISTINCT peer) AS collaboratorCount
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
 * Note what the graph does here that a join table would not. There is no
 * "collaboration" row anywhere in the database — the relationship is *derived*
 * by walking Artist -> Recording <- Artist, and the same traversal returns the
 * evidence (which tracks, in which roles) in the same pass.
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
 */
export const NEIGHBOURHOOD_RING = `
MATCH (a:Artist {mbid: $mbid})-[${CREDIT}]->(rec:Recording)<-[${CREDIT}]-(peer:Artist)
WHERE peer.mbid <> $mbid
WITH a, peer, count(DISTINCT rec) AS weight
ORDER BY weight DESC, peer.name ASC
LIMIT $limit
RETURN ${artist("peer")} AS artist, weight
`;

/**
 * The edges *between* the ring members.
 *
 * This is the half that makes the map worth drawing. Without it you get a
 * star — a list with extra steps. With it you can see that Thundercat,
 * Flying Lotus and Kamasi Washington form a triangle while a one-off feature
 * hangs off the side, which is the actual shape of a scene.
 *
 * Kept as its own query rather than folded into the ring query so that an
 * artist whose collaborators have never met still returns a ring instead of
 * an empty result.
 */
export const NEIGHBOURHOOD_LINKS = `
MATCH (left:Artist)-[${CREDIT}]->(rec:Recording)<-[${CREDIT}]-(right:Artist)
WHERE left.mbid IN $mbids AND right.mbid IN $mbids AND left.mbid < right.mbid
RETURN left.mbid AS source, right.mbid AS target, count(DISTINCT rec) AS weight
`;

// ---------------------------------------------------------------------------
// Multi-hop: the shortest chain of credits between two artists
// ---------------------------------------------------------------------------

/**
 * The flagship traversal.
 *
 * Finds the shortest chain of shared credits between two artists, where each
 * step alternates Artist -> Recording -> Artist. Two degrees of separation is
 * therefore a four-relationship path, and the query searches to a depth of
 * ten, i.e. five collaborations deep.
 *
 * The depth bound has to be a literal in Cypher — it is part of the pattern,
 * not a value — so the supported bounds live in `PATH_QUERIES` below and a
 * caller selects one by validated number. No request data is ever spliced
 * into query text; the two artists arrive as `$fromMbid` and `$toMbid`.
 *
 * Returning the whole path (nodes *and* relationships) in one round trip is
 * what lets the UI narrate the route — "played on this track, which was
 * produced by that person, who mixed…" — rather than just reporting a number.
 */
function shortestPathQuery(maxDepth: number): string {
  return `
MATCH (a:Artist {mbid: $fromMbid}), (b:Artist {mbid: $toMbid})
MATCH path = shortestPath((a)-[${CREDIT}*..${maxDepth}]-(b))
RETURN
  [n IN nodes(path) | {
    kind: head(labels(n)),
    mbid: n.mbid,
    name: n.name,
    title: n.title,
    year: n.year
  }] AS nodes,
  [r IN relationships(path) | {
    kind: type(r),
    role: r.role,
    detail: r.detail,
    billing: r.billing,
    fromMbid: startNode(r).mbid,
    toMbid: endNode(r).mbid
  }] AS edges,
  length(path) AS hops
`;
}

/** Supported search depths, in relationships. 10 hops = five collaborations. */
export const PATH_DEPTHS = [4, 6, 8, 10] as const;
export type PathDepth = (typeof PATH_DEPTHS)[number];

export const PATH_QUERIES: Record<PathDepth, string> = {
  4: shortestPathQuery(4),
  6: shortestPathQuery(6),
  8: shortestPathQuery(8),
  10: shortestPathQuery(10),
};

/**
 * Fallback used when `shortestPath` is unavailable.
 *
 * CognoDB implements openCypher, and `shortestPath` is a Neo4j extension
 * rather than part of the openCypher core, so the app probes for it once and
 * degrades to this if it is missing: a fixed-length pattern match at each even
 * depth in turn, stopping at the first that returns a row. Because collabs are
 * two relationships each, only even lengths can connect two artists.
 *
 * It finds a genuinely shortest path (depths are tried in ascending order) and
 * `LIMIT 1` keeps the engine from enumerating an exponential number of walks.
 */
function fixedDepthPathQuery(depth: number): string {
  return `
MATCH path = (a:Artist {mbid: $fromMbid})-[${CREDIT}*${depth}..${depth}]-(b:Artist {mbid: $toMbid})
RETURN
  [n IN nodes(path) | {
    kind: head(labels(n)),
    mbid: n.mbid,
    name: n.name,
    title: n.title,
    year: n.year
  }] AS nodes,
  [r IN relationships(path) | {
    kind: type(r),
    role: r.role,
    detail: r.detail,
    billing: r.billing,
    fromMbid: startNode(r).mbid,
    toMbid: endNode(r).mbid
  }] AS edges,
  length(path) AS hops
LIMIT 1
`;
}

export const FIXED_DEPTH_PATH_QUERIES: Record<number, string> = {
  2: fixedDepthPathQuery(2),
  4: fixedDepthPathQuery(4),
  6: fixedDepthPathQuery(6),
  8: fixedDepthPathQuery(8),
  10: fixedDepthPathQuery(10),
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
 * Bounded deliberately: only the artist's `$viaLimit` closest collaborators
 * are considered as routes. On a 0.5 vCPU instance an unbounded second-degree
 * expansion from a hub artist is tens of thousands of paths, and the answer
 * barely moves past the first couple of dozen.
 */
export const SOLE_CONNECTORS = `
MATCH (a:Artist {mbid: $mbid})-[${CREDIT}]->(rec:Recording)<-[${CREDIT}]-(via:Artist)
WHERE via.mbid <> $mbid
WITH a, via, count(DISTINCT rec) AS closeness
ORDER BY closeness DESC, via.name ASC
LIMIT $viaLimit
WITH a, collect(via) AS vias
UNWIND vias AS via
MATCH (via)-[${CREDIT}]->(:Recording)<-[${CREDIT}]-(far:Artist)
WHERE far.mbid <> $mbid
  AND NOT far IN vias
  AND NOT (a)${COLLAB}(far)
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
 * The interesting predicate is the negative one: `NOT (a)-->(:Recording)<--(c)`
 * asks "no path of this shape exists", which a graph engine answers by trying
 * to expand and failing fast. The relational equivalent is a `NOT EXISTS`
 * subquery over the same double self-join you just did positively.
 */
export const NEAR_MISSES = `
MATCH (a:Artist {mbid: $mbid})-[${CREDIT}]->(rec:Recording)<-[${CREDIT}]-(via:Artist)
WHERE via.mbid <> $mbid
WITH a, via, count(DISTINCT rec) AS closeness
ORDER BY closeness DESC, via.name ASC
LIMIT $viaLimit
MATCH (via)-[${CREDIT}]->(:Recording)<-[${CREDIT}]-(candidate:Artist)
WHERE candidate.mbid <> $mbid
  AND candidate.mbid <> via.mbid
  AND NOT (a)${COLLAB}(candidate)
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
 * Filtered by `creditCount` (a degree counter denormalised onto Artist at seed
 * time) so the scan starts from a few hundred well-connected artists rather
 * than every node in the graph. On the free tier that is the difference
 * between a query that answers and one that times out.
 */
export const SCENE_BRIDGES = `
MATCH (a:Artist)
WHERE a.creditCount >= $minCredits
MATCH (a)-[${CREDIT}]->(:Recording)<-[${CREDIT}]-(peer:Artist)
WHERE peer.mbid <> a.mbid
WITH a, collect(DISTINCT peer) AS peers
WHERE size(peers) >= $minCollaborators
UNWIND peers AS peer
MATCH (peer)-[tag:TAGGED_AS]->(g:Genre)
WITH a, size(peers) AS peerCount, g.name AS genre, sum(tag.count) AS votes
ORDER BY votes DESC
WITH a, peerCount, collect(genre) AS genres
RETURN
  ${artist("a")} AS artist,
  peerCount,
  size(genres) AS genreSpan,
  genres[..8] AS genres
ORDER BY genreSpan DESC, peerCount DESC, a.name ASC
LIMIT $limit
`;

/**
 * The busiest people in the graph, by distinct collaborators rather than by
 * track count — a session drummer on one long album should not outrank someone
 * who has worked with fifty different artists.
 */
export const MOST_CONNECTED = `
MATCH (a:Artist)
WHERE a.creditCount >= $minCredits
MATCH (a)-[${CREDIT}]->(:Recording)<-[${CREDIT}]-(peer:Artist)
WHERE peer.mbid <> a.mbid
WITH a, count(DISTINCT peer) AS collaboratorCount
RETURN ${artist("a")} AS artist, collaboratorCount
ORDER BY collaboratorCount DESC, a.name ASC
LIMIT $limit
`;

// ---------------------------------------------------------------------------
// Housekeeping
// ---------------------------------------------------------------------------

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
