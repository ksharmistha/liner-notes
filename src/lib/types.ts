/**
 * The shapes the UI works with.
 *
 * Deliberately not the same as the graph's own shapes: a component should not
 * have to know that "collaborator" is a derived two-hop traversal rather than
 * a stored row. Everything here is plain JSON — no driver types leak past the
 * service layer.
 */

export type Artist = {
  mbid: string;
  name: string;
  type: string | null;
  country: string | null;
  disambiguation: string | null;
  beginYear: number | null;
  endYear: number | null;
  creditCount: number;
};

export type ArtistProfile = {
  artist: Artist;
  genres: string[];
  recordingCount: number;
  collaboratorCount: number;
};

export type Membership = {
  artist: Artist;
  beginYear: number | null;
  endYear: number | null;
};

export type Memberships = {
  /** Groups this artist has been part of. */
  partOf: Membership[];
  /** People who have been part of this artist, when the artist is a group. */
  members: Membership[];
};

export type RecordingRef = {
  mbid: string;
  title: string;
  year: number | null;
};

export type Collaborator = {
  artist: Artist;
  /** How many recordings the two share. */
  sharedCount: number;
  sharedExamples: RecordingRef[];
  /** What the collaborator did on those recordings ("producer", "bass", …). */
  roles: string[];
};

export type CreditKind = "PERFORMED_ON" | "PRODUCED" | "ENGINEERED";

export type Credit = {
  artist: Artist;
  kind: CreditKind;
  role: string;
  detail: string | null;
  billing: string | null;
};

export type RecordingDetail = {
  recording: RecordingRef & { lengthSec: number | null };
  credits: Credit[];
};

export type NeighbourhoodNode = {
  artist: Artist;
  /** Shared recordings with the artist at the centre; 0 for the centre itself. */
  weight: number;
};

export type NeighbourhoodLink = {
  source: string;
  target: string;
  weight: number;
};

export type Neighbourhood = {
  root: Artist;
  ring: NeighbourhoodNode[];
  links: NeighbourhoodLink[];
};

/**
 * A stop on a collaboration path.
 *
 * Always an artist. Paths traverse the materialised `COLLABORATED_WITH` edge,
 * which joins two artists directly, so recordings no longer appear as nodes —
 * the recording that justifies a step travels on the edge instead.
 */
export type PathNode = {
  mbid: string;
  name: string;
};

/**
 * One collaboration step, carrying its own evidence.
 *
 * `sharedCount` is how many recordings the two people both appear on, and
 * `via*` is the representative one (the earliest, chosen at seed time) so the
 * step can narrate itself without a second lookup. The `via` fields are
 * nullable because a pair can be derived from a recording that carries no
 * usable title or year.
 */
export type PathEdge = {
  fromMbid: string;
  toMbid: string;
  /** Recordings the two artists both appear on. Always at least 1. */
  sharedCount: number;
  viaMbid: string | null;
  viaTitle: string | null;
  viaYear: number | null;
};

export type CollaborationPath = {
  nodes: PathNode[];
  edges: PathEdge[];
  /**
   * Degrees of separation.
   *
   * One `COLLABORATED_WITH` relationship is one degree, so this is exactly the
   * number of edges in the path and exactly the number people mean when they
   * say "two degrees". There is no longer a separate hop count to reconcile:
   * under the old Artist -> Recording <- Artist model a degree was two
   * relationships, which is the arithmetic this replaces.
   */
  degrees: number;
};

export type SoleConnector = {
  artist: Artist;
  unlockedCount: number;
  examples: Array<{ mbid: string; name: string }>;
};

export type NearMiss = {
  artist: Artist;
  mutualCount: number;
  mutuals: Array<{ mbid: string; name: string }>;
};

export type SceneBridge = {
  artist: Artist;
  peerCount: number;
  genreSpan: number;
  genres: string[];
};

export type ConnectedArtist = {
  artist: Artist;
  collaboratorCount: number;
};

export type GraphStats = {
  artists: number;
  recordings: number;
  genres: number;
  credits: number;
};

/** Health of the layer the seed script derives. See `MODEL_HEALTH`. */
export type ModelHealth = {
  artists: number;
  linkedArtists: number;
  scenedArtists: number;
  collaborationEdges: number;
};
