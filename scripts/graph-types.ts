/**
 * The on-disk shape of the dataset: `data/graph.json`.
 *
 * The fetch script writes this file and the seed script reads it. Keeping the
 * two halves separated by a plain JSON snapshot means seeding a fresh CognoDB
 * instance never touches the network, and the exact data behind the hosted
 * demo is reviewable in the repository.
 */

export type ArtistNode = {
  mbid: string;
  name: string;
  sortName: string;
  /** "Person" | "Group" | "Orchestra" | ... as MusicBrainz reports it. */
  type: string | null;
  country: string | null;
  area: string | null;
  disambiguation: string | null;
  beginYear: number | null;
  endYear: number | null;
  /** True when this artist was one of the crawl roots. */
  isSeed: boolean;
};

export type RecordingNode = {
  mbid: string;
  title: string;
  year: number | null;
  /** Duration in seconds; MusicBrainz reports milliseconds. */
  lengthSec: number | null;
};

export type GenreNode = {
  name: string;
};

/** `role` is the normalised credit; `detail` keeps the raw MusicBrainz nuance. */
export type CreditEdge = {
  artist: string;
  recording: string;
  /** PERFORMED_ON | PRODUCED | ENGINEERED */
  type: "PERFORMED_ON" | "PRODUCED" | "ENGINEERED";
  role: string;
  detail: string | null;
  /** Only set for PERFORMED_ON: "main" or "featured" billing on the credit line. */
  billing: string | null;
};

export type MemberOfEdge = {
  member: string;
  group: string;
  beginYear: number | null;
  endYear: number | null;
};
export type TaggedAsEdge = { artist: string; genre: string; count: number };

export type GraphSnapshot = {
  meta: {
    source: string;
    license: string;
    generatedAtNote: string;
    seedArtistCount: number;
    counts: Record<string, number>;
  };
  artists: ArtistNode[];
  recordings: RecordingNode[];
  genres: GenreNode[];
  credits: CreditEdge[];
  memberOf: MemberOfEdge[];
  taggedAs: TaggedAsEdge[];
};
