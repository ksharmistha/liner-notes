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

export type PathNode =
  | { kind: "Artist"; mbid: string; name: string }
  | { kind: "Recording"; mbid: string; name: string; year: number | null };

export type PathEdge = {
  kind: CreditKind;
  role: string;
  detail: string | null;
  billing: string | null;
  fromMbid: string;
  toMbid: string;
};

export type CollaborationPath = {
  nodes: PathNode[];
  edges: PathEdge[];
  /** Relationships traversed. Two per collaboration, so 4 hops = 2 degrees. */
  hops: number;
  /** Degrees of separation — `hops / 2`, which is the number people mean. */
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
