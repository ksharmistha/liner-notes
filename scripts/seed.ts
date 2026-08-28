/**
 * Loads `data/graph.json` into a CognoDB instance.
 *
 *   npm run seed              # merge the snapshot in
 *   npm run seed -- --reset   # wipe the database first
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
 *  - **Two denormalised properties.** `Artist.searchName` (lowercased name)
 *    and `Artist.creditCount` (degree) are computed here rather than at query
 *    time. Both are covered by indexes and both exist to keep the interactive
 *    queries inside what half a vCPU can do.
 */

import "./load-env";

import { readFile } from "node:fs/promises";
import path from "node:path";

import { closeDriver, writeQuery } from "../src/lib/db";
import { AppError } from "../src/lib/errors";
import { toSearchName } from "../src/lib/search-name";
import type { GraphSnapshot } from "./graph-types";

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
    a.creditCount = row.creditCount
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

  if (RESET) await resetDatabase();
  await applySchema();

  // Degree, computed once here instead of on every request. It is what the
  // "well-connected artists only" filters in the analysis queries key off.
  const creditCounts = new Map<string, number>();
  for (const credit of snapshot.credits) {
    creditCounts.set(credit.artist, (creditCounts.get(credit.artist) ?? 0) + 1);
  }

  console.log("Nodes");
  await runBatched(
    "artists",
    snapshot.artists.map((artist) => ({
      ...artist,
      searchName: toSearchName(artist.name),
      creditCount: creditCounts.get(artist.mbid) ?? 0,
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
