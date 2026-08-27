/**
 * Builds `data/graph.json` by crawling real credits from MusicBrainz.
 *
 *   npm run fetch -- --pages 4 --expand 120 --min-recordings 2
 *
 * The crawl works outward from the roots in `data/seed-artists.ts`:
 *
 *   1. Resolve each root to a MusicBrainz id.
 *   2. Page through every root's recordings, reading both the credit line
 *      (who is billed on the track) and the relationships (who produced,
 *      played, engineered). Keep only recordings that involve more than one
 *      person — a solo track adds a node and no edge, which is not what this
 *      app is about.
 *   3. Take the collaborators that showed up most often and crawl their
 *      recordings too. This is what closes triangles: without it the graph is
 *      a set of stars around the roots rather than a connected scene.
 *   4. Prune artists who appear on only one recording, then fetch full details
 *      (country, active years, tags, band membership) for everyone who is left.
 *
 * Every response is cached on disk, so re-running is cheap and an interrupted
 * crawl resumes where it stopped.
 */

import { writeFile } from "node:fs/promises";
import path from "node:path";

import { SEED_ARTISTS } from "../data/seed-artists";
import {
  browseRecordings,
  getArtist,
  getStats,
  searchArtist,
  setOffline,
  type MbArtist,
  type MbRecording,
  type MbRelation,
} from "./musicbrainz";
import type {
  ArtistNode,
  CreditEdge,
  GraphSnapshot,
  MemberOfEdge,
  RecordingNode,
  TaggedAsEdge,
} from "./graph-types";

// --- options ---

function intFlag(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const parsed = Number.parseInt(process.argv[index + 1] ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const PAGES_PER_SEED = intFlag("pages", 4);
const EXPAND_COUNT = intFlag("expand", 120);
const PAGES_PER_EXPANSION = intFlag("expand-pages", 1);
const MIN_RECORDINGS = intFlag("min-recordings", 2);
/** `--offline` builds from the response cache only, making no network calls. */
const OFFLINE = process.argv.includes("--offline");
/** `--out <path>` overrides the snapshot destination. */
const OUT_PATH = (() => {
  const index = process.argv.indexOf("--out");
  return index === -1 ? "data/graph.json" : (process.argv[index + 1] ?? "data/graph.json");
})();
const MAX_TAGS_PER_ARTIST = 6;
/** Tags below this vote count are noise (misspellings, one-off jokes). */
const MIN_TAG_VOTES = 2;

/**
 * Tags that are not genres.
 *
 * MusicBrainz tagging is free-form, so the same field carries "nu jazz" and
 * "2010s". A decade is a useful thing to know and a useless thing to call a
 * genre: left in, it attaches to almost every popular artist, which both
 * clutters the chips and inflates the "how many genres do this person's
 * collaborators span?" ranking with a dimension that says nothing about
 * musical range.
 */
function isGenreTag(name: string): boolean {
  const value = name.trim().toLowerCase();
  if (/^\d{4}s$/.test(value)) return false; // 1990s, 2010s
  if (/^\d{4}$/.test(value)) return false; // a bare year
  if (/^(19|20)\d0's$/.test(value)) return false; // 1990's
  return true;
}

// --- credit normalisation ---

type MappedCredit = { type: CreditEdge["type"]; role: string; detail: string | null };

/**
 * Collapses MusicBrainz's ~40 recording-artist relationship types into the
 * three the data model cares about: who is *heard* on the track, who *shaped*
 * it, and who *captured* it. The original nuance survives in `role`/`detail`,
 * so nothing is lost — it is just no longer part of the graph's type system.
 *
 * Returning `null` drops the relation. Business relations (copyright, A&R,
 * publishing) describe a contract, not a musical contribution.
 */
function mapRelation(relation: MbRelation): MappedCredit | null {
  const attributes = (relation.attributes ?? []).filter(Boolean);
  const detail = attributes.length > 0 ? attributes.join(", ") : null;

  switch (relation.type) {
    case "vocal":
      return { type: "PERFORMED_ON", role: "vocals", detail };
    case "instrument":
      return { type: "PERFORMED_ON", role: "instrument", detail };
    case "performer":
    case "performing orchestra":
      return { type: "PERFORMED_ON", role: "performer", detail };
    case "programming":
      return { type: "PERFORMED_ON", role: "programming", detail };
    case "conductor":
      return { type: "PERFORMED_ON", role: "conductor", detail };

    case "producer":
      return { type: "PRODUCED", role: attributes.includes("co") ? "co-producer" : "producer", detail };
    case "remixer":
      return { type: "PRODUCED", role: "remixer", detail };
    case "mix-DJ":
      return { type: "PRODUCED", role: "mix DJ", detail };
    case "arranger":
    case "instrument arranger":
    case "vocal arranger":
    case "orchestrator":
      return { type: "PRODUCED", role: "arranger", detail };

    case "engineer":
      return { type: "ENGINEERED", role: "engineer", detail };
    case "recording":
      return { type: "ENGINEERED", role: "recording engineer", detail };
    case "mix":
      return { type: "ENGINEERED", role: "mixing engineer", detail };
    case "mastering":
      return { type: "ENGINEERED", role: "mastering engineer", detail };
    case "audio":
    case "sound":
      return { type: "ENGINEERED", role: "audio engineer", detail };

    default:
      return null;
  }
}

// --- helpers ---

const yearOf = (date?: string | null): number | null => {
  const year = Number.parseInt((date ?? "").slice(0, 4), 10);
  return Number.isFinite(year) && year > 1900 && year < 2100 ? year : null;
};

/** Dedup key: same song, same people. Different masters of one track collapse into one node. */
const recordingKey = (recording: MbRecording): string => {
  const title = recording.title
    .toLowerCase()
    .replace(/\s*[([].*?[)\]]\s*/g, " ") // drop "(remix)", "[explicit]", "(live at ...)"
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const credited = (recording["artist-credit"] ?? [])
    .map((credit) => credit.artist.id)
    .sort()
    .join(",");
  return `${title}::${credited}`;
};

type ParsedRecording = {
  node: RecordingNode;
  credits: CreditEdge[];
  /** Distinct artists involved — used to decide whether the track is a collaboration. */
  participants: Set<string>;
  artistRefs: Map<string, { name: string; sortName: string; type: string | null; country: string | null }>;
};

function parseRecording(recording: MbRecording): ParsedRecording | null {
  const credits: CreditEdge[] = [];
  const participants = new Set<string>();
  const artistRefs = new Map<string, { name: string; sortName: string; type: string | null; country: string | null }>();
  const seenEdges = new Set<string>();

  const remember = (ref: { id: string; name: string; "sort-name"?: string; type?: string | null; country?: string | null }) => {
    if (!artistRefs.has(ref.id)) {
      artistRefs.set(ref.id, {
        name: ref.name,
        sortName: ref["sort-name"] ?? ref.name,
        type: ref.type ?? null,
        country: ref.country ?? null,
      });
    }
  };

  const addCredit = (artistId: string, edge: MappedCredit, billing: string | null) => {
    // One edge per (artist, type, role). A player credited with three
    // instruments becomes three edges; the same instrument twice becomes one.
    const key = `${artistId}|${edge.type}|${edge.role}|${edge.detail ?? ""}`;
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    credits.push({
      artist: artistId,
      recording: recording.id,
      type: edge.type,
      role: edge.role,
      detail: edge.detail,
      billing,
    });
    participants.add(artistId);
  };

  // The credit line: "A$AP Rocky feat. Kendrick Lamar, Joey Bada$$".
  // MusicBrainz hangs the joinphrase off the element *before* the join, so
  // everyone after the first "feat." is a featured artist.
  let featured = false;
  for (const credit of recording["artist-credit"] ?? []) {
    remember(credit.artist);
    addCredit(credit.artist.id, { type: "PERFORMED_ON", role: "main artist", detail: null }, featured ? "featured" : "main");
    if (/\bfeat\.?\b|\bfeaturing\b|\bwith\b/i.test(credit.joinphrase ?? "")) featured = true;
  }

  for (const relation of recording.relations ?? []) {
    if (!relation.artist) continue;
    const mapped = mapRelation(relation);
    if (!mapped) continue;
    remember(relation.artist);
    addCredit(relation.artist.id, mapped, null);
  }

  // A track with one person on it is a node with no collaboration edge.
  if (participants.size < 2) return null;

  return {
    node: {
      mbid: recording.id,
      title: recording.title,
      year: yearOf(recording["first-release-date"]),
      lengthSec: recording.length ? Math.round(recording.length / 1000) : null,
    },
    credits,
    participants,
    artistRefs,
  };
}

// --- crawl ---

type Accumulator = {
  recordingsByKey: Map<string, ParsedRecording>;
  artistRefs: Map<string, { name: string; sortName: string; type: string | null; country: string | null }>;
};

async function crawlArtist(mbid: string, pages: number, acc: Accumulator, label: string): Promise<void> {
  for (let page = 0; page < pages; page += 1) {
    let browse;
    try {
      browse = await browseRecordings(mbid, page * 100);
    } catch (err) {
      console.warn(`  ! ${label}: page ${page + 1} failed (${(err as Error).message}) — moving on`);
      return;
    }
    if (!browse || browse.recordings.length === 0) return;

    for (const recording of browse.recordings) {
      const parsed = parseRecording(recording);
      if (!parsed) continue;

      for (const [id, ref] of parsed.artistRefs) {
        if (!acc.artistRefs.has(id)) acc.artistRefs.set(id, ref);
      }

      const key = recordingKey(recording);
      const existing = acc.recordingsByKey.get(key);
      // Prefer the version with the most credits; ties go to the earlier year.
      if (
        !existing ||
        parsed.credits.length > existing.credits.length ||
        (parsed.credits.length === existing.credits.length &&
          (parsed.node.year ?? 9999) < (existing.node.year ?? 9999))
      ) {
        acc.recordingsByKey.set(key, parsed);
      }
    }

    if ((page + 1) * 100 >= browse["recording-count"]) return;
  }
}

async function resolveSeeds(): Promise<Array<{ name: string; mbid: string }>> {
  const resolved: Array<{ name: string; mbid: string }> = [];

  for (const seed of SEED_ARTISTS) {
    if (seed.mbid) {
      resolved.push({ name: seed.name, mbid: seed.mbid });
      continue;
    }
    const search = await searchArtist(seed.name);
    const best = search?.artists?.[0];
    if (!best) {
      console.warn(`  ! could not resolve "${seed.name}" — skipping`);
      continue;
    }
    if (best.name.toLowerCase() !== seed.name.toLowerCase()) {
      console.warn(`  ~ "${seed.name}" resolved to "${best.name}" (${best.disambiguation ?? "no disambiguation"})`);
    }
    resolved.push({ name: best.name, mbid: best.id });
  }

  return resolved;
}

// --- assembly ---

async function main(): Promise<void> {
  setOffline(OFFLINE);
  console.log(`Liner Notes — building ${OUT_PATH} from MusicBrainz\n`);
  if (OFFLINE) {
    console.log("  offline: using the response cache only, no network calls\n");
  }
  console.log(
    `  pages/seed=${PAGES_PER_SEED}  expand=${EXPAND_COUNT}  pages/expansion=${PAGES_PER_EXPANSION}  min-recordings=${MIN_RECORDINGS}\n`,
  );

  const acc: Accumulator = { recordingsByKey: new Map(), artistRefs: new Map() };

  console.log("1/5  Resolving crawl roots…");
  const seeds = await resolveSeeds();
  const seedIds = new Set(seeds.map((seed) => seed.mbid));
  console.log(`     ${seeds.length} roots resolved\n`);

  console.log("2/5  Crawling recordings for each root…");
  for (const [index, seed] of seeds.entries()) {
    await crawlArtist(seed.mbid, PAGES_PER_SEED, acc, seed.name);
    console.log(
      `     [${String(index + 1).padStart(2)}/${seeds.length}] ${seed.name.padEnd(24)} ` +
        `${acc.recordingsByKey.size} collaborations · ${acc.artistRefs.size} artists`,
    );
  }
  console.log();

  console.log("3/5  Expanding through the busiest collaborators…");
  const appearances = new Map<string, number>();
  for (const parsed of acc.recordingsByKey.values()) {
    for (const artistId of parsed.participants) {
      appearances.set(artistId, (appearances.get(artistId) ?? 0) + 1);
    }
  }
  const frontier = [...appearances.entries()]
    .filter(([id]) => !seedIds.has(id))
    .sort((a, b) => b[1] - a[1])
    .slice(0, EXPAND_COUNT)
    .map(([id]) => id);

  for (const [index, artistId] of frontier.entries()) {
    const name = acc.artistRefs.get(artistId)?.name ?? artistId;
    await crawlArtist(artistId, PAGES_PER_EXPANSION, acc, name);
    if ((index + 1) % 10 === 0 || index === frontier.length - 1) {
      console.log(
        `     [${String(index + 1).padStart(3)}/${frontier.length}] ${acc.recordingsByKey.size} collaborations · ${acc.artistRefs.size} artists`,
      );
    }
  }
  console.log();

  console.log("4/5  Pruning, then fetching artist details…");
  const parsedRecordings = [...acc.recordingsByKey.values()];

  // Recount now that expansion has finished, and keep artists who show up on
  // enough tracks to be worth a node. Crawl leaves — someone credited exactly
  // once, at the edge of the frontier — add size without adding structure.
  const finalAppearances = new Map<string, number>();
  for (const parsed of parsedRecordings) {
    for (const artistId of parsed.participants) {
      finalAppearances.set(artistId, (finalAppearances.get(artistId) ?? 0) + 1);
    }
  }
  const keptArtists = new Set(
    [...finalAppearances.entries()]
      .filter(([id, count]) => seedIds.has(id) || count >= MIN_RECORDINGS)
      .map(([id]) => id),
  );
  console.log(`     ${keptArtists.size} artists kept of ${finalAppearances.size}`);

  const artists: ArtistNode[] = [];
  const taggedAs: TaggedAsEdge[] = [];
  const memberOf: MemberOfEdge[] = [];
  const genreNames = new Set<string>();
  const memberEdgeKeys = new Set<string>();

  const keptList = [...keptArtists];
  for (const [index, artistId] of keptList.entries()) {
    let detail: MbArtist | null = null;
    try {
      detail = await getArtist(artistId);
    } catch (err) {
      console.warn(`  ! artist ${artistId} lookup failed (${(err as Error).message})`);
    }

    const ref = acc.artistRefs.get(artistId);
    artists.push({
      mbid: artistId,
      name: detail?.name ?? ref?.name ?? "Unknown artist",
      sortName: detail?.["sort-name"] ?? ref?.sortName ?? ref?.name ?? "Unknown artist",
      type: detail?.type ?? ref?.type ?? null,
      country: detail?.country ?? ref?.country ?? null,
      area: detail?.area?.name ?? detail?.["begin-area"]?.name ?? null,
      disambiguation: detail?.disambiguation?.trim() || null,
      beginYear: yearOf(detail?.["life-span"]?.begin),
      endYear: yearOf(detail?.["life-span"]?.end),
      isSeed: seedIds.has(artistId),
    });

    // Tags are crowd-sourced, so a single vote means very little. Taking the
    // top few well-voted tags gives a usable genre signal without importing
    // every stray label someone once applied.
    const tags = (detail?.tags ?? [])
      .filter((tag) => tag.count >= MIN_TAG_VOTES && tag.name.length < 40 && isGenreTag(tag.name))
      .sort((a, b) => b.count - a.count)
      .slice(0, MAX_TAGS_PER_ARTIST);
    for (const tag of tags) {
      const name = tag.name.toLowerCase().trim();
      genreNames.add(name);
      taggedAs.push({ artist: artistId, genre: name, count: tag.count });
    }

    for (const relation of detail?.relations ?? []) {
      if (relation.type !== "member of band" || !relation.artist) continue;
      // Fetching the person gives the band as the target; fetching the band
      // gives the person. Normalise both into member -> group.
      const isBackward = relation.direction === "backward";
      const member = isBackward ? relation.artist.id : artistId;
      const group = isBackward ? artistId : relation.artist.id;
      const key = `${member}->${group}`;
      if (member === group || memberEdgeKeys.has(key)) continue;
      memberEdgeKeys.add(key);
      memberOf.push({
        member,
        group,
        beginYear: yearOf(relation.begin),
        endYear: yearOf(relation.end),
      });
    }

    if ((index + 1) % 25 === 0 || index === keptList.length - 1) {
      console.log(`     [${String(index + 1).padStart(4)}/${keptList.length}] artists detailed`);
    }
  }
  console.log();

  console.log("5/5  Writing snapshot…");

  // Rebuild the edge lists against the pruned artist set, then drop any
  // recording that lost so many participants it is no longer a collaboration.
  const recordings: RecordingNode[] = [];
  const credits: CreditEdge[] = [];

  for (const parsed of parsedRecordings) {
    const survivingCredits = parsed.credits.filter((credit) => keptArtists.has(credit.artist));
    const survivingArtists = new Set(survivingCredits.map((credit) => credit.artist));
    if (survivingArtists.size < 2) continue;

    recordings.push(parsed.node);
    credits.push(...survivingCredits);
  }

  const finalMemberOf = memberOf.filter(
    (edge) => keptArtists.has(edge.member) && keptArtists.has(edge.group),
  );

  const snapshot: GraphSnapshot = {
    meta: {
      source: "MusicBrainz WS/2 (https://musicbrainz.org)",
      license:
        "MusicBrainz core data is released into the public domain (CC0); derived tag data is CC BY-NC-SA 3.0.",
      generatedAtNote:
        "Regenerate with `npm run fetch`. Responses are cached under data/.cache, so a re-run is nearly free.",
      seedArtistCount: seeds.length,
      counts: {
        artists: artists.length,
        recordings: recordings.length,
        genres: genreNames.size,
        credits: credits.length,
        memberOf: finalMemberOf.length,
        taggedAs: taggedAs.length,
      },
    },
    artists: artists.sort((a, b) => a.sortName.localeCompare(b.sortName)),
    recordings: recordings.sort((a, b) => a.title.localeCompare(b.title)),
    genres: [...genreNames].sort().map((name) => ({ name })),
    credits,
    memberOf: finalMemberOf,
    taggedAs,
  };

  const outputPath = path.resolve(process.cwd(), OUT_PATH);
  await writeFile(outputPath, `${JSON.stringify(snapshot, null, 1)}\n`, "utf8");

  const { cacheHits, networkCalls, retries, cacheMisses } = getStats();
  console.log(`     wrote ${path.relative(process.cwd(), outputPath)}`);
  console.log(`\nCounts: ${JSON.stringify(snapshot.meta.counts, null, 2)}`);
  console.log(
    `\nRequests: ${networkCalls} network, ${cacheHits} from cache, ${retries} retried` +
      (cacheMisses > 0 ? `, ${cacheMisses} skipped (offline)` : "") +
      ".",
  );
}

main().catch((err) => {
  console.error("\nFetch failed:", err);
  process.exitCode = 1;
});
