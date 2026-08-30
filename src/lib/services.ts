/**
 * The application's data services.
 *
 * Route handlers and Server Components call these; nothing above this layer
 * touches Cypher or the driver. Each function owns the mapping from a query
 * result to the plain-JSON shapes in `types.ts`.
 */

import type { RecordShape } from "neo4j-driver";

import {
  ARTIST_COLLABORATORS,
  ARTIST_MEMBERSHIPS,
  ARTIST_PROFILE,
  DEFAULT_PATH_DEPTH,
  FEATURED_ARTISTS,
  FIXED_DEPTH_PATH_QUERIES,
  GRAPH_STATS,
  MODEL_HEALTH,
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
import { AppError, toAppError } from "./errors";
import { toSearchName } from "./search-name";
import type {
  Artist,
  ArtistProfile,
  Collaborator,
  CollaborationPath,
  ConnectedArtist,
  GraphStats,
  Memberships,
  ModelHealth,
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
          })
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

/**
 * The path row exactly as the Cypher projection returns it.
 *
 * Written out rather than inferred so that a change to the projection in
 * `queries.ts` shows up here as a type error instead of as `undefined` in the
 * rendered chain — which is what the previous `as unknown as` cast allowed to
 * happen when the path model changed underneath it.
 */
type RawPathRow = {
  nodes: Array<{ mbid: string; name: string | null }>;
  edges: Array<{
    fromMbid: string;
    toMbid: string;
    sharedCount: number | null;
    viaMbid: string | null;
    viaTitle: string | null;
    viaYear: number | null;
  }>;
  degrees: number;
};

/**
 * Maps one path row, filling in the two things the graph is allowed to leave
 * null: an artist with no stored name, and a pair whose representative
 * recording had no usable title.
 */
function toCollaborationPath(raw: RawPathRow): CollaborationPath {
  return {
    nodes: raw.nodes.map((node) => ({
      mbid: node.mbid,
      name: node.name ?? "Unknown artist",
    })),
    edges: raw.edges.map((edge) => ({
      fromMbid: edge.fromMbid,
      toMbid: edge.toMbid,
      sharedCount: edge.sharedCount ?? 1,
      viaMbid: edge.viaMbid,
      viaTitle: edge.viaTitle,
      viaYear: edge.viaYear,
    })),
    // One COLLABORATED_WITH relationship is one degree, so the path length the
    // query returns *is* the answer. No halving.
    degrees: raw.degrees,
  };
}

/** Reads a path row off a record without widening it through `unknown`. */
function readPathRow(row: RecordShape): RawPathRow {
  return {
    nodes: row.nodes as RawPathRow["nodes"],
    edges: row.edges as RawPathRow["edges"],
    degrees: row.degrees as number,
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
  maxDepth: PathDepth = DEFAULT_PATH_DEPTH,
): Promise<CollaborationPath | null> {
  if (fromMbid === toMbid) {
    throw AppError.badRequest("Pick two different artists.");
  }

  if (shortestPathSupported !== false) {
    try {
      const path = await readOne(PATH_QUERIES[maxDepth], { fromMbid, toMbid }, readPathRow);
      shortestPathSupported = true;
      return path ? toCollaborationPath(path) : null;
    } catch (err) {
      if (!looksUnsupported(err)) throw err;
      console.warn("shortestPath unavailable on this instance — using fixed-depth probing.");
      shortestPathSupported = false;
    }
  }

  // Fallback: try each depth in turn and take the first hit. Ascending order
  // means the first path found is still a shortest one.
  //
  // A fixed-length pattern match has no path deduplication, so its cost grows
  // exponentially with depth where `shortestPath`'s does not — measured on the
  // c0 instance, depth 1 and 2 answer in about a second and depth 3 exceeds the
  // read budget outright. So a timeout here is not a failure of *this* search,
  // it is the engine telling us it cannot probe this deep. Reporting "no path"
  // would be a lie (we stopped looking), and surfacing a bare 504 would blame
  // the query the user asked for, so it is reported as the capability limit it
  // is.
  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const query = FIXED_DEPTH_PATH_QUERIES[depth];
    if (!query) continue;
    try {
      const path = await readOne(query, { fromMbid, toMbid }, readPathRow);
      if (path) return toCollaborationPath(path);
    } catch (err) {
      const error = toAppError(err);
      if (error.kind !== "timeout") throw error;
      throw AppError.timeout(
        err,
        `This instance has no shortestPath, and searching ${depth} collaborations ` +
          `deep without it exceeds the time limit. Any path between these two is ` +
          `more than ${depth - 1} collaborations long.`,
      );
    }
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
  );
}

/**
 * `minGenreSpan` and `minCollaborators` are floors on the stored properties,
 * not the performance pre-filter the old `minCredits` was. They exist so the
 * ranking cannot be topped by someone with two tagged collaborators and a
 * technically-wide span.
 */
export async function getSceneBridges(
  limit = 12,
  minGenreSpan = 5,
  minCollaborators = 8,
): Promise<SceneBridge[]> {
  return readQuery(
    SCENE_BRIDGES,
    { limit: asInt(limit), minGenreSpan: asInt(minGenreSpan), minCollaborators: asInt(minCollaborators) },
    (row) => ({
      artist: row.artist as Artist,
      peerCount: row.peerCount as number,
      genreSpan: row.genreSpan as number,
      genres: row.genres as string[],
    }),
  );
}

export async function getMostConnected(
  limit = 12,
  minCollaborators = 5,
): Promise<ConnectedArtist[]> {
  return readQuery(
    MOST_CONNECTED,
    { limit: asInt(limit), minCollaborators: asInt(minCollaborators) },
    (row) => ({
      artist: row.artist as Artist,
      collaboratorCount: row.collaboratorCount as number,
    }),
  );
}

export async function getGraphStats(): Promise<GraphStats | null> {
  return readOne(GRAPH_STATS, {}, (row) => ({
    artists: row.artists as number,
    recordings: row.recordings as number,
    genres: row.genres as number,
    credits: row.credits as number,
  }));
}

/**
 * Confirms the derived layer actually exists in the database.
 *
 * Used by `npm run verify`. An instance loaded by an older seed script has
 * every node and credit but no collaboration edges, which every query above
 * reports as an empty result rather than an error.
 */
export async function getModelHealth(): Promise<ModelHealth | null> {
  return readOne(MODEL_HEALTH, {}, (row) => ({
    artists: row.artists as number,
    linkedArtists: row.linkedArtists as number,
    scenedArtists: row.scenedArtists as number,
    collaborationEdges: row.collaborationEdges as number,
  }));
}

export async function getFeaturedArtists(limit = 12): Promise<Artist[]> {
  return readQuery(FEATURED_ARTISTS, { limit: asInt(limit) }, (row) => row.artist as Artist);
}
