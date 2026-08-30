/**
 * Loads `data/graph.json` into a CognoDB instance.
 *
 *   npm run seed                # merge the snapshot in
 *   npm run seed -- --dry-run   # derive and report, write nothing
 *   npm run seed -- --reset     # wipe the database first
 *
 * Design notes, since this is the script that decides how the database
 * actually performs:
 *
 *  - **Everything is parameterised.** Each step sends one static Cypher string
 *    plus a `$rows` array and lets `UNWIND` do the work. No query text is ever
 *    built from data.
 *  - **Batched.** The free (c0) instance has 256 MB of RAM. Sending 40,000
 *    credits in one transaction would not fit; batches of a few hundred keep
 *    each transaction small and let progress survive a hiccup.
 *  - **Idempotent.** Everything is `MERGE`, so re-running tops the database up
 *    rather than duplicating it. `--reset` is for when you want a clean load.
 *  - **Denormalised properties and one materialised edge.** `searchName`,
 *    `creditCount`, `collaboratorCount`, `genreSpan` and `sceneGenres` are
 *    computed here rather than at query time, and the `COLLABORATED_WITH`
 *    relationship is derived here rather than traversed. All of it is indexed,
 *    and all of it exists for the same reason: these are whole-graph
 *    aggregates over an immutable snapshot, so recomputing them per request
 *    means half a vCPU redoing identical work until it times out.
 *
 * Re-running is safe. Every statement is a `MERGE`, so a second run updates
 * the properties and edges in place; `--reset` is only for a clean load.
 */

import "./load-env";

import { readFile } from "node:fs/promises";
import path from "node:path";

import { closeDriver, writeQuery } from "../src/lib/db";
import { AppError } from "../src/lib/errors";
import { toSearchName } from "../src/lib/search-name";
import type { GraphSnapshot, RecordingNode } from "./graph-types";

/**
 * Batch sizes, split by node vs relationship.
 *
 * Node MERGEs touch one index and one record each; relationship MERGEs match
 * two nodes and then write an edge, so they cost several times as much. On the
 * free (c0) instance — 0.5 burstable vCPU, 256 MB — a 500-row relationship
 * batch exceeds the transaction timeout outright, which is how the first full
 * seed against CognoDB failed partway through.
 */
const NODE_BATCH_SIZE = 500;
const RELATIONSHIP_BATCH_SIZE = 200;
/** Stop halving here; below this the round-trip overhead dominates. */
const MIN_BATCH_SIZE = 25;
const RESET = process.argv.includes("--reset");
/**
 * `--dry-run` derives everything and reports it without touching the database.
 *
 * The derived layer is where a seeding mistake hides — a pairing rule that
 * silently isolates artists looks identical to a healthy run until the app
 * renders empty. This lets you check the numbers before committing a write.
 */
const DRY_RUN = process.argv.includes("--dry-run");

/** `--file <path>` loads an alternative snapshot; handy for smoke tests. */
const SNAPSHOT_FILE = (() => {
  const index = process.argv.indexOf("--file");
  return index === -1 ? "data/graph.json" : (process.argv[index + 1] ?? "data/graph.json");
})();

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }
  return batches;
}

/** Tracks how often a batch had to be split, so the run can report it. */
let splitCount = 0;

/**
 * Writes one batch, halving and retrying if the transaction times out.
 *
 * A managed instance's throughput is not knowable ahead of time — it varies
 * with the plan, the region and whatever else is sharing the box — so rather
 * than guessing a batch size that is safe everywhere and slow everywhere, this
 * starts optimistic and backs off only where it has to. A timeout rolls the
 * transaction back and every statement here is a MERGE, so retrying a smaller
 * slice is safe and cannot double-write.
 *
 * Only timeouts trigger a split. A constraint violation or a syntax error
 * would fail identically at every size, so those propagate immediately instead
 * of being retried log2(n) times.
 */
async function writeBatch<T>(cypher: string, rows: T[]): Promise<void> {
  try {
    await writeQuery(cypher, { rows });
  } catch (err) {
    const timedOut = err instanceof AppError && err.kind === "timeout";
    if (!timedOut || rows.length <= MIN_BATCH_SIZE) throw err;

    splitCount += 1;
    const half = Math.ceil(rows.length / 2);
    await writeBatch(cypher, rows.slice(0, half));
    await writeBatch(cypher, rows.slice(half));
  }
}

/** Runs one statement per batch, reporting progress on a single line. */
async function runBatched<T>(
  label: string,
  rows: T[],
  cypher: string,
  batchSize: number,
): Promise<void> {
  if (rows.length === 0) {
    console.log(`  ${label.padEnd(22)} nothing to load`);
    return;
  }
  const batches = chunk(rows, batchSize);
  let done = 0;
  for (const batch of batches) {
    await writeBatch(cypher, batch);
    done += batch.length;
    process.stdout.write(`\r  ${label.padEnd(22)} ${done}/${rows.length}`);
  }
  process.stdout.write(`\r  ${label.padEnd(22)} ${rows.length}/${rows.length}\n`);
}

/**
 * Constraints double as indexes for the `mbid` lookups every query starts
 * from, and stop a re-run from creating a second copy of a node.
 *
 * Applied one at a time and tolerantly: schema DDL is the part of Cypher where
 * implementations differ most, and a managed instance that rejects one
 * statement should not stop the data load. Without a uniqueness constraint the
 * `MERGE`s below still keep the graph correct — they just do more work.
 */
const SCHEMA_STATEMENTS = [
  "CREATE CONSTRAINT artist_mbid IF NOT EXISTS FOR (a:Artist) REQUIRE a.mbid IS UNIQUE",
  "CREATE CONSTRAINT recording_mbid IF NOT EXISTS FOR (r:Recording) REQUIRE r.mbid IS UNIQUE",
  "CREATE CONSTRAINT genre_name IF NOT EXISTS FOR (g:Genre) REQUIRE g.name IS UNIQUE",
  "CREATE INDEX artist_search_name IF NOT EXISTS FOR (a:Artist) ON (a.searchName)",
  "CREATE INDEX artist_credit_count IF NOT EXISTS FOR (a:Artist) ON (a.creditCount)",
  "CREATE INDEX artist_collaborator_count IF NOT EXISTS FOR (a:Artist) ON (a.collaboratorCount)",
  "CREATE INDEX artist_genre_span IF NOT EXISTS FOR (a:Artist) ON (a.genreSpan)",
];

const MERGE_ARTISTS = `
UNWIND $rows AS row
MERGE (a:Artist { mbid: row.mbid })
SET a.name = row.name,
    a.searchName = row.searchName,
    a.sortName = row.sortName,
    a.type = row.type,
    a.country = row.country,
    a.area = row.area,
    a.disambiguation = row.disambiguation,
    a.beginYear = row.beginYear,
    a.endYear = row.endYear,
    a.isSeed = row.isSeed,
    a.creditCount = row.creditCount,
    a.collaboratorCount = row.collaboratorCount,
    a.genreSpan = row.genreSpan,
    a.sceneGenres = row.sceneGenres
`;

const MERGE_RECORDINGS = `
UNWIND $rows AS row
MERGE (r:Recording { mbid: row.mbid })
SET r.title = row.title,
    r.year = row.year,
    r.lengthSec = row.lengthSec
`;

const MERGE_GENRES = `
UNWIND $rows AS row
MERGE (:Genre { name: row.name })
`;

/**
 * Credits are split by relationship type before loading, because the type is
 * part of the pattern and cannot be parameterised — `MERGE (a)-[:$type]->(b)`
 * is not valid Cypher. Three static statements, selected by a value from our
 * own closed set, is the honest way to do this.
 */
const MERGE_CREDITS: Record<string, string> = {
  PERFORMED_ON: `
UNWIND $rows AS row
MATCH (a:Artist { mbid: row.artist })
MATCH (r:Recording { mbid: row.recording })
MERGE (a)-[c:PERFORMED_ON { role: row.role }]->(r)
SET c.detail = row.detail, c.billing = row.billing
`,
  PRODUCED: `
UNWIND $rows AS row
MATCH (a:Artist { mbid: row.artist })
MATCH (r:Recording { mbid: row.recording })
MERGE (a)-[c:PRODUCED { role: row.role }]->(r)
SET c.detail = row.detail
`,
  ENGINEERED: `
UNWIND $rows AS row
MATCH (a:Artist { mbid: row.artist })
MATCH (r:Recording { mbid: row.recording })
MERGE (a)-[c:ENGINEERED { role: row.role }]->(r)
SET c.detail = row.detail
`,
};

/**
 * The materialised collaboration edge.
 *
 * Everything the app asks is some form of "who has this person worked with",
 * which is the two-hop pattern Artist -> Recording <- Artist. Anchored to one
 * artist that is cheap; but the second-degree analyses expand it again from
 * every neighbour, and path finding expands it repeatedly at unknown depth.
 * Measured on a c0 instance those took minutes or never returned, against
 * milliseconds locally.
 *
 * So the pair is computed once, here, from the snapshot already in memory —
 * costing the database nothing — and stored as a single edge carrying its own
 * evidence: how many recordings the two share, and one representative
 * recording so a path can still narrate itself without a second lookup.
 *
 * Stored once per pair with `a.mbid < b.mbid` and always traversed
 * undirected, so there is exactly one edge between any two artists.
 */
const MERGE_COLLABORATED_WITH = `
UNWIND $rows AS row
MATCH (a:Artist { mbid: row.a })
MATCH (b:Artist { mbid: row.b })
MERGE (a)-[c:COLLABORATED_WITH]->(b)
SET c.sharedCount = row.sharedCount,
    c.viaMbid = row.viaMbid,
    c.viaTitle = row.viaTitle,
    c.viaYear = row.viaYear
`;

const MERGE_MEMBER_OF = `
UNWIND $rows AS row
MATCH (member:Artist { mbid: row.member })
MATCH (band:Artist { mbid: row.group })
MERGE (member)-[m:MEMBER_OF]->(band)
SET m.beginYear = row.beginYear, m.endYear = row.endYear
`;

const MERGE_TAGGED_AS = `
UNWIND $rows AS row
MATCH (a:Artist { mbid: row.artist })
MATCH (g:Genre { name: row.genre })
MERGE (a)-[t:TAGGED_AS]->(g)
SET t.count = row.count
`;

/** Deletes in bounded batches so a wipe never opens one enormous transaction. */
const DELETE_BATCH = `
MATCH (n)
WITH n LIMIT 2000
DETACH DELETE n
RETURN count(n) AS deleted
`;

async function applySchema(): Promise<void> {
  console.log("Schema");
  for (const statement of SCHEMA_STATEMENTS) {
    const name = statement.split(" ")[2];
    try {
      await writeQuery(statement);
      console.log(`  ${"applied".padEnd(22)} ${name}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`  ${"skipped".padEnd(22)} ${name} — ${message}`);
    }
  }
  console.log();
}

async function resetDatabase(): Promise<void> {
  console.log("Reset");
  let total = 0;
  for (;;) {
    const rows = await writeQuery<{ deleted: number }>(DELETE_BATCH);
    const deleted = rows[0]?.deleted ?? 0;
    if (deleted === 0) break;
    total += deleted;
    process.stdout.write(`\r  ${"deleted".padEnd(22)} ${total} nodes`);
  }
  process.stdout.write(`\r  ${"deleted".padEnd(22)} ${total} nodes\n\n`);
}

async function main(): Promise<void> {
  const snapshotPath = path.resolve(process.cwd(), SNAPSHOT_FILE);
  let snapshot: GraphSnapshot;
  try {
    snapshot = JSON.parse(await readFile(snapshotPath, "utf8")) as GraphSnapshot;
  } catch {
    throw new Error(
      `Could not read ${path.relative(process.cwd(), snapshotPath)}. ` +
        `Run \`npm run fetch\` first, or check out the committed snapshot.`,
    );
  }

  console.log("Liner Notes — seeding CognoDB\n");
  console.log(`  source: ${snapshot.meta.source}`);
  console.log(`  ${JSON.stringify(snapshot.meta.counts)}\n`);

  if (!DRY_RUN) {
    if (RESET) await resetDatabase();
    await applySchema();
  }

  // ---------------------------------------------------------------------
  // Everything below is derived here, in memory, from the snapshot.
  //
  // These are whole-graph aggregates over an immutable dataset. Computing them
  // at query time means recomputing the same answer on every request, and on a
  // 0.5 vCPU instance the two ranking queries could not do it at all — they
  // were still running after 90 seconds. Computing them once at load costs the
  // database nothing, because the work happens on this machine.
  // ---------------------------------------------------------------------

  const creditCounts = new Map<string, number>();
  for (const credit of snapshot.credits) {
    creditCounts.set(credit.artist, (creditCounts.get(credit.artist) ?? 0) + 1);
  }

  /** Recording -> the distinct artists credited on it. */
  const participantsByRecording = new Map<string, string[]>();
  for (const credit of snapshot.credits) {
    const existing = participantsByRecording.get(credit.recording);
    if (existing) {
      if (!existing.includes(credit.artist)) existing.push(credit.artist);
    } else {
      participantsByRecording.set(credit.recording, [credit.artist]);
    }
  }

  const recordingsById = new Map(snapshot.recordings.map((r) => [r.mbid, r]));

  /** Recording -> the artists billed as its lead, from the credit roles. */
  const leadsByRecording = new Map<string, Set<string>>();
  for (const credit of snapshot.credits) {
    if (credit.role !== "main artist") continue;
    const existing = leadsByRecording.get(credit.recording);
    if (existing) existing.add(credit.artist);
    else leadsByRecording.set(credit.recording, new Set([credit.artist]));
  }

  /**
   * Artist pairs, with the evidence for each.
   *
   * All-pairs over a recording's cast is quadratic, so a crowded record is the
   * one shape that can blow this up: a 60-name cast is ~1,800 edges asserting
   * that everyone on it collaborated with everyone else, which is not what the
   * word means.
   *
   * An earlier guard skipped those recordings outright, which was the wrong
   * trade: dropping them left 17 artists with no collaboration edge at all, so
   * their neighbourhood rendered empty and no path could reach them. A cap that
   * manufactures false "not connected" answers costs more than it saves.
   *
   * The threshold is set above anything in this dataset, deliberately, because
   * of what the crowded recordings turned out to be. All ten with more than 40
   * credits are from one album — Kamasi Washington's *Heaven and Earth* (2018)
   * — with 34-40 instrumentalists and a 13-15 voice choir. That is a large
   * ensemble playing one session, not a compilation: the horn section
   * demonstrably did work with the rhythm section, and pairing them is the
   * *correct* answer rather than an inflated one. Reducing that record to a
   * star around the billed lead cost Thundercat 25 real collaborators, and
   * bought about 1,300 edges — 5% of the graph. Bad trade.
   *
   * So the cap now sits at 64, above this snapshot's largest cast (55), and
   * exists as a backstop for a future crawl rather than as a rule that fires on
   * data we have measured. Above it, a recording is *reduced* rather than
   * dropped: every participant is joined to the billed lead instead of to each
   * other, which is linear rather than quadratic. At that size a compilation is
   * the likelier explanation than an orchestra, and a star still beats dropping
   * the record entirely. Where a snapshot has no billed lead, the most-credited
   * participant stands in, so connectivity never depends on well-formed data.
   */
  const MAX_CAST_FOR_FULL_PAIRING = 64;
  type Pair = { a: string; b: string; sharedCount: number; viaMbid: string | null; viaTitle: string | null; viaYear: number | null };
  const pairs = new Map<string, Pair>();
  let crowdedRecordings = 0;

  /** Records one pair, keeping the earliest dated recording as the evidence. */
  function addPair(first: string, second: string, recording: RecordingNode | undefined): void {
    const [a, b] = first < second ? [first, second] : [second, first];
    const key = `${a}|${b}`;
    const existing = pairs.get(key);
    if (existing) {
      existing.sharedCount += 1;
      if (recording?.year && (existing.viaYear === null || recording.year < existing.viaYear)) {
        existing.viaMbid = recording.mbid;
        existing.viaTitle = recording.title;
        existing.viaYear = recording.year;
      }
      return;
    }
    pairs.set(key, {
      a,
      b,
      sharedCount: 1,
      viaMbid: recording?.mbid ?? null,
      viaTitle: recording?.title ?? null,
      viaYear: recording?.year ?? null,
    });
  }

  for (const [recordingMbid, artists] of participantsByRecording) {
    const recording = recordingsById.get(recordingMbid);
    const sorted = [...artists].sort();

    if (sorted.length <= MAX_CAST_FOR_FULL_PAIRING) {
      for (let i = 0; i < sorted.length; i += 1) {
        for (let j = i + 1; j < sorted.length; j += 1) {
          addPair(sorted[i], sorted[j], recording);
        }
      }
      continue;
    }

    // Crowded: connect the cast to the lead(s) only.
    crowdedRecordings += 1;
    const billed = [...(leadsByRecording.get(recordingMbid) ?? [])]
      .filter((mbid) => artists.includes(mbid))
      .sort();

    // The fallback keys off the *filtered* list, not off whether the recording
    // had a billed lead at all. Those are the same thing today — a billed lead
    // is drawn from this recording's own credits, so it is always a
    // participant — but if they ever diverged, an empty hub list would give
    // this recording's whole cast no edges at all, which is the exact failure
    // (silently isolated artists) that this branch exists to avoid.
    const hubs =
      billed.length > 0
        ? billed
        : // No usable lead: the most-credited participant stands in, with the
          // mbid as a deterministic tie-break so re-seeding is stable.
          [
            [...sorted].sort(
              (x, y) =>
                (creditCounts.get(y) ?? 0) - (creditCounts.get(x) ?? 0) || x.localeCompare(y),
            )[0],
          ];

    for (const hub of hubs) {
      for (const participant of sorted) {
        if (participant !== hub) addPair(hub, participant, recording);
      }
    }
  }

  /** Adjacency, used for the two per-artist rankings below. */
  const neighbours = new Map<string, Set<string>>();
  for (const pair of pairs.values()) {
    (neighbours.get(pair.a) ?? neighbours.set(pair.a, new Set()).get(pair.a)!).add(pair.b);
    (neighbours.get(pair.b) ?? neighbours.set(pair.b, new Set()).get(pair.b)!).add(pair.a);
  }

  /** Artist -> its own genre tags, with vote weights. */
  const tagsByArtist = new Map<string, Array<{ genre: string; count: number }>>();
  for (const tag of snapshot.taggedAs) {
    const list = tagsByArtist.get(tag.artist);
    if (list) list.push({ genre: tag.genre, count: tag.count });
    else tagsByArtist.set(tag.artist, [{ genre: tag.genre, count: tag.count }]);
  }

  /**
   * "Scene reach": the genres represented among an artist's collaborators.
   *
   * Deliberately not the artist's own tags. The question the app asks is not
   * what someone plays, but how many different rooms they get called into.
   */
  const sceneByArtist = new Map<string, { span: number; top: string[] }>();
  for (const [artistMbid, peers] of neighbours) {
    const votes = new Map<string, number>();
    for (const peer of peers) {
      for (const tag of tagsByArtist.get(peer) ?? []) {
        votes.set(tag.genre, (votes.get(tag.genre) ?? 0) + tag.count);
      }
    }
    const ranked = [...votes.entries()].sort((x, y) => y[1] - x[1]);
    sceneByArtist.set(artistMbid, { span: ranked.length, top: ranked.slice(0, 8).map(([g]) => g) });
  }

  const isolated = snapshot.artists.filter((a) => !neighbours.has(a.mbid)).length;
  console.log(
    `Derived: ${pairs.size.toLocaleString()} collaboration pairs ` +
      `(${crowdedRecordings} recording(s) over ${MAX_CAST_FOR_FULL_PAIRING} credits reduced to a star around the billed lead)`,
  );
  console.log(
    `         ${snapshot.artists.length - isolated}/${snapshot.artists.length} artists have at least one collaborator` +
      `${isolated > 0 ? ` — ${isolated} isolated` : ""}`,
  );

  if (DRY_RUN) {
    console.log("\n--dry-run: nothing was written. Re-run without the flag to load.");
    return;
  }
  console.log("");

  console.log("Nodes");
  await runBatched(
    "artists",
    snapshot.artists.map((artist) => ({
      ...artist,
      searchName: toSearchName(artist.name),
      creditCount: creditCounts.get(artist.mbid) ?? 0,
      collaboratorCount: neighbours.get(artist.mbid)?.size ?? 0,
      genreSpan: sceneByArtist.get(artist.mbid)?.span ?? 0,
      sceneGenres: sceneByArtist.get(artist.mbid)?.top ?? [],
    })),
    MERGE_ARTISTS,
    NODE_BATCH_SIZE,
  );
  await runBatched("recordings", snapshot.recordings, MERGE_RECORDINGS, NODE_BATCH_SIZE);
  await runBatched("genres", snapshot.genres, MERGE_GENRES, NODE_BATCH_SIZE);

  console.log("\nRelationships");
  for (const [type, cypher] of Object.entries(MERGE_CREDITS)) {
    const rows = snapshot.credits.filter((credit) => credit.type === type);
    await runBatched(type.toLowerCase(), rows, cypher, RELATIONSHIP_BATCH_SIZE);
  }
  await runBatched(
    "collaborated_with",
    [...pairs.values()],
    MERGE_COLLABORATED_WITH,
    RELATIONSHIP_BATCH_SIZE,
  );
  await runBatched("member_of", snapshot.memberOf, MERGE_MEMBER_OF, RELATIONSHIP_BATCH_SIZE);
  await runBatched("tagged_as", snapshot.taggedAs, MERGE_TAGGED_AS, RELATIONSHIP_BATCH_SIZE);

  if (splitCount > 0) {
    console.log(
      `\n  ${splitCount} batch(es) were split after a timeout — the instance is running close to its limit.`,
    );
  }
  console.log("\nDone. Run `npm run verify` to exercise the queries.");
}

main()
  .catch((err) => {
    if (err instanceof AppError) {
      console.error(`\n${err.userMessage}${err.hint ? `\n${err.hint}` : ""}`);
    } else {
      console.error("\nSeed failed:", err);
    }
    process.exitCode = 1;
  })
  .finally(closeDriver);
