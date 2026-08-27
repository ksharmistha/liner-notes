/**
 * Crawl roots for the MusicBrainz fetch.
 *
 * These are only starting points — the crawler follows real credits outward
 * from here, so the artists that end up in the graph are whoever these people
 * actually recorded with, not a list I curated by hand.
 *
 * The roots are chosen to span several scenes that are known to overlap
 * (jazz <-> hip-hop through Flying Lotus and Robert Glasper, rock <->
 * electronic through Radiohead and Björk, and so on). That overlap is what
 * makes the "who connects two scenes?" queries interesting rather than
 * trivially empty.
 *
 * `mbid` is pinned wherever the name is ambiguous, so the crawl is
 * reproducible and does not depend on search ranking.
 */

export type SeedArtist = {
  name: string;
  /** MusicBrainz id. When omitted the crawler resolves the name by search. */
  mbid?: string;
};

export const SEED_ARTISTS: SeedArtist[] = [
  // --- hip-hop ---
  { name: "Kendrick Lamar", mbid: "381086ea-f511-4aba-bdf9-71c753dc5077" },
  { name: "Kanye West", mbid: "164f0d73-1234-4e2c-8743-d77bf2191051" },
  { name: "Tyler, the Creator" },
  { name: "Pharrell Williams" },
  { name: "Missy Elliott" },
  { name: "Q-Tip" },
  { name: "MF DOOM" },
  { name: "Danny Brown" },
  { name: "Vince Staples" },
  { name: "Little Simz" },
  { name: "Freddie Gibbs" },
  { name: "Madlib" },
  { name: "The Alchemist" },
  { name: "J Dilla" },
  { name: "Yasiin Bey", mbid: "f5c4c27e-5902-4fc0-adfb-7775da3d5363" },
  { name: "Earl Sweatshirt" },

  // --- soul / r&b ---
  { name: "Frank Ocean" },
  { name: "Erykah Badu" },
  { name: "D'Angelo" },
  { name: "Solange" },
  { name: "SZA" },
  { name: "Anderson .Paak" },
  { name: "Bilal" },

  // --- jazz (the bridge into hip-hop) ---
  { name: "Robert Glasper" },
  { name: "Kamasi Washington" },
  { name: "Thundercat" },
  { name: "Terrace Martin" },
  { name: "Herbie Hancock" },
  { name: "Christian Scott" },
  { name: "Makaya McCraven" },
  { name: "Shabaka Hutchings" },
  { name: "Esperanza Spalding" },

  // --- electronic ---
  { name: "Flying Lotus" },
  { name: "Four Tet" },
  { name: "Bonobo" },
  { name: "Jamie xx" },
  { name: "Floating Points" },
  { name: "Caribou" },
  { name: "Mount Kimbie" },
  { name: "Burial" },
  { name: "Jon Hopkins" },

  // --- rock / indie / art pop ---
  { name: "Radiohead" },
  { name: "Thom Yorke" },
  { name: "Björk" },
  { name: "St. Vincent" },
  { name: "Bon Iver" },
  { name: "David Byrne" },
  { name: "Sufjan Stevens" },
  { name: "Blood Orange" },
  { name: "Arca" },

  // --- afrobeats / global ---
  { name: "Burna Boy" },
  { name: "Wizkid" },
  { name: "Tems" },
  { name: "Rosalía" },
  { name: "Sampha" },
];
