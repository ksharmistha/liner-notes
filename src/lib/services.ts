/**
 * The application's data services.
 *
 * Route handlers and Server Components call these; nothing above this layer
 * touches Cypher or the driver. Each function owns the mapping from a query
 * result to the plain-JSON shapes in `types.ts`.
 */

import {
  ARTIST_COLLABORATORS,
  ARTIST_MEMBERSHIPS,
  ARTIST_PROFILE,
  FEATURED_ARTISTS,
  FIXED_DEPTH_PATH_QUERIES,
  GRAPH_STATS,
  MOST_CONNECTED,
  NEAR_MISSES,
  NEIGHBOURHOOD_LINKS,
  NEIGHBOURHOOD_RING,
  PATH_QUERIES,
  RECORDING_CREDITS,
  SCENE_BRIDGES,
  SEARCH_ARTISTS,
  SOLE_CONNECTORS,
  type PathDepth,
} from "@/cypher/queries";
import { asInt, readOne, readQuery } from "./db";
import { AppError } from "./errors";
import { toSearchName } from "./search-name";
import type {
  Artist,
  ArtistProfile,
  Collaborator,
  CollaborationPath,
  ConnectedArtist,
  GraphStats,
  Memberships,
  NearMiss,
  Neighbourhood,
  NeighbourhoodLink,
  RecordingDetail,
  SceneBridge,
  SoleConnector,
} from "./types";

// ---------------------------------------------------------------------------
// Search and lookup
// ---------------------------------------------------------------------------

export async function searchArtists(term: string, limit = 12): Promise<Artist[]> {
  const normalised = toSearchName(term);
  if (normalised.length < 2) return [];
  return readQuery(
    SEARCH_ARTISTS,
    { term: normalised, limit: asInt(limit) },
    (row) => row.artist as Artist,
  );
}

export async function getArtistProfile(mbid: string): Promise<ArtistProfile | null> {
  return readOne(ARTIST_PROFILE, { mbid }, (row) => ({
    artist: row.artist as Artist,
    genres: (row.genres as string[]).filter(Boolean),
    recordingCount: row.recordingCount as number,
    collaboratorCount: row.collaboratorCount as number,
  }));
}

export async function getMemberships(mbid: string): Promise<Memberships> {
  const result = await readOne(ARTIST_MEMBERSHIPS, { mbid }, (row) => ({
    partOf: row.partOf as Memberships["partOf"],
    members: row.members as Memberships["members"],
  }));
  return result ?? { partOf: [], members: [] };
}

export async function getRecording(mbid: string): Promise<RecordingDetail | null> {
  return readOne(RECORDING_CREDITS, { mbid }, (row) => ({
    recording: row.recording as RecordingDetail["recording"],
    credits: row.credits as RecordingDetail["credits"],
  }));
}

export async function getCollaborators(mbid: string, limit = 40): Promise<Collaborator[]> {
  return readQuery(ARTIST_COLLABORATORS, { mbid, limit: asInt(limit) }, (row) => ({
    artist: row.artist as Artist,
    sharedCount: row.sharedCount as number,
    sharedExamples: row.sharedExamples as Collaborator["sharedExamples"],
    // The same role can arrive from several recordings; the query keeps the
    // raw list cheap and the dedupe happens here where it costs nothing.
    roles: [...new Set(row.roles as string[])].slice(0, 5),
  }));
}

// ---------------------------------------------------------------------------
// The collaboration map
// ---------------------------------------------------------------------------

export async function getNeighbourhood(mbid: string, limit = 24): Promise<Neighbourhood | null> {
  const profile = await getArtistProfile(mbid);
  if (!profile) return null;

  const ring = await readQuery(NEIGHBOURHOOD_RING, { mbid, limit: asInt(limit) }, (row) => ({
    artist: row.artist as Artist,
    weight: row.weight as number,
  }));

  // The centre is included so the links query returns its spokes too, in the
  // same pass that finds the edges between ring members.
  const mbids = [mbid, ...ring.map((entry) => entry.artist.mbid)];
  const links =
    mbids.length > 1
      ? await readQuery(
          NEIGHBOURHOOD_LINKS,
          { mbids },
          (row): NeighbourhoodLink => ({
            source: row.source as string,
            target: row.target as string,
            weight: row.weight as number,
          }),
          { timeoutMs: 20_000 },
        )
      : [];

  return { root: profile.artist, ring, links };
}

// ---------------------------------------------------------------------------
// Shortest path, with a capability probe
// ---------------------------------------------------------------------------

/**
 * `shortestPath` is a Neo4j extension rather than openCypher core, so we do not
 * assume CognoDB has it. The first path request finds out; the answer is
 * remembered for the life of the process so the cost is paid at most once.
 */
let shortestPathSupported: boolean | null = null;

/** True when a failure looks like "the server does not know this construct". */
function looksUnsupported(error: unknown): boolean {
  const cause = error instanceof AppError ? error.cause : error;
  const message = cause instanceof Error ? cause.message : String(cause ?? "");
  return /shortestpath|syntaxerror|unknown function|not supported|unsupported|invalidsyntax/i.test(
    message,
  );
}

type RawPath = {
  nodes: Array<{ kind: string; mbid: string; name: string | null; title: string | null; year: number | null }>;
  edges: CollaborationPath["edges"];
  hops: number;
};

function toCollaborationPath(raw: RawPath): CollaborationPath {
  return {
    nodes: raw.nodes.map((node) =>
      node.kind === "Recording"
        ? { kind: "Recording" as const, mbid: node.mbid, name: node.title ?? "Untitled", year: node.year }
        : { kind: "Artist" as const, mbid: node.mbid, name: node.name ?? "Unknown artist" },
    ),
    edges: raw.edges,
    hops: raw.hops,
    degrees: Math.ceil(raw.hops / 2),
  };
}

/**
 * Finds the shortest chain of shared credits between two artists.
 *
 * Returns `null` when the two are not connected within `maxDepth`, which is a
 * real answer rather than an error — the graph is a crawled subset of
 * MusicBrainz, so plenty of pairs genuinely have no route inside it.
 */
export async function findCollaborationPath(
  fromMbid: string,
  toMbid: string,
  maxDepth: PathDepth = 8,
): Promise<CollaborationPath | null> {
  if (fromMbid === toMbid) {
    throw AppError.badRequest("Pick two different artists.");
  }

  if (shortestPathSupported !== false) {
    try {
      const path = await readOne(
        PATH_QUERIES[maxDepth],
        { fromMbid, toMbid },
        (row) => row as unknown as RawPath,
        { timeoutMs: 25_000 },
      );
      shortestPathSupported = true;
      return path ? toCollaborationPath(path) : null;
    } catch (err) {
      if (!looksUnsupported(err)) throw err;
      console.warn("shortestPath unavailable on this instance — using fixed-depth probing.");
      shortestPathSupported = false;
    }
  }

  // Fallback: try each even depth in turn and take the first hit. Ascending
  // order means the first path found is still a shortest one.
  for (let depth = 2; depth <= maxDepth; depth += 2) {
    const query = FIXED_DEPTH_PATH_QUERIES[depth];
    if (!query) continue;
    const path = await readOne(
      query,
      { fromMbid, toMbid },
      (row) => row as unknown as RawPath,
      { timeoutMs: 25_000 },
    );
    if (path) return toCollaborationPath(path);
  }

  return null;
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export async function getSoleConnectors(
  mbid: string,
  limit = 6,
  viaLimit = 25,
): Promise<SoleConnector[]> {
  return readQuery(
    SOLE_CONNECTORS,
    { mbid, limit: asInt(limit), viaLimit: asInt(viaLimit) },
    (row) => ({
      artist: row.artist as Artist,
      unlockedCount: row.unlockedCount as number,
      examples: row.examples as SoleConnector["examples"],
    }),
    { timeoutMs: 25_000 },
  );
}

export async function getNearMisses(
  mbid: string,
  limit = 8,
  viaLimit = 25,
): Promise<NearMiss[]> {
  return readQuery(
    NEAR_MISSES,
    { mbid, limit: asInt(limit), viaLimit: asInt(viaLimit) },
    (row) => ({
      artist: row.artist as Artist,
      mutualCount: row.mutualCount as number,
      mutuals: row.mutuals as NearMiss["mutuals"],
    }),
    { timeoutMs: 25_000 },
  );
}

export async function getSceneBridges(
  limit = 12,
  minCredits = 25,
  minCollaborators = 8,
): Promise<SceneBridge[]> {
  return readQuery(
    SCENE_BRIDGES,
    { limit: asInt(limit), minCredits: asInt(minCredits), minCollaborators: asInt(minCollaborators) },
    (row) => ({
      artist: row.artist as Artist,
      peerCount: row.peerCount as number,
      genreSpan: row.genreSpan as number,
      genres: row.genres as string[],
    }),
    { timeoutMs: 30_000 },
  );
}

export async function getMostConnected(limit = 12, minCredits = 25): Promise<ConnectedArtist[]> {
  return readQuery(
    MOST_CONNECTED,
    { limit: asInt(limit), minCredits: asInt(minCredits) },
    (row) => ({
      artist: row.artist as Artist,
      collaboratorCount: row.collaboratorCount as number,
    }),
    { timeoutMs: 30_000 },
  );
}

export async function getGraphStats(): Promise<GraphStats | null> {
  return readOne(GRAPH_STATS, {}, (row) => row as unknown as GraphStats);
}

export async function getFeaturedArtists(limit = 12): Promise<Artist[]> {
  return readQuery(FEATURED_ARTISTS, { limit: asInt(limit) }, (row) => row.artist as Artist);
}
