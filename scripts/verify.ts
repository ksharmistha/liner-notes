/**
 * Exercises every query against the live database and prints what came back.
 *
 *   npm run verify
 *
 * This is the script to run after seeding, and the one to run first when
 * something looks wrong. It answers three questions in order: can we connect,
 * is there data, and does each query still return the shape the UI expects.
 *
 * It picks its own subjects from the data rather than hard-coding names, so it
 * keeps working after a re-crawl with different seed artists.
 */

import "./load-env";

import { checkHealth, closeDriver, MAX_READ_TIMEOUT_MS } from "../src/lib/db";
import { DEFAULT_PATH_DEPTH } from "../src/cypher/queries";
import { collaborationPhrase } from "../src/lib/credit-phrases";
import { AppError } from "../src/lib/errors";
import {
  findCollaborationPath,
  getArtistProfile,
  getCollaborators,
  getFeaturedArtists,
  getGraphStats,
  getMostConnected,
  getModelHealth,
  getNearMisses,
  getNeighbourhood,
  getRecording,
  getSceneBridges,
  getSoleConnectors,
  searchArtists,
} from "../src/lib/services";

const PASS = "  ok  ";
const WARN = " slow ";
const FAIL = " fail ";
let failures = 0;
let warnings = 0;

/**
 * A query that merely *returns* is not a passing query.
 *
 * `most connected` used to finish at ~9.0s against a 9.0s read budget, which
 * reported as a pass and failed in production the first time the instance was
 * busy. Anything using more than this share of the budget is called out as
 * having no headroom.
 */
const HEADROOM_RATIO = 0.5;
const HEADROOM_MS = MAX_READ_TIMEOUT_MS * HEADROOM_RATIO;

/**
 * The multi-hop traversal gets a larger allowance than everything else, and it
 * is worth being explicit about why rather than quietly widening the rule.
 *
 * Every other query here backs a page that is rendered at build time or on a
 * revalidation timer, so its latency lands in `next build` and it has to be
 * genuinely quick. The path search is the one query a person triggers by
 * pressing a button, behind a loading state, and it is inherently the most
 * expensive thing the app does: measured on the c0 instance `shortestPath`
 * costs roughly what its depth bound implies regardless of where the answer
 * is. Holding it to the same number as an indexed property scan would not make
 * it faster, it would just make the check dishonest.
 */
const PATH_BUDGET_MS = 6_000;

async function step<T>(
  name: string,
  fn: () => Promise<T>,
  describe: (value: T) => string,
  budgetMs: number = HEADROOM_MS,
): Promise<T | null> {
  const startedAt = Date.now();
  try {
    const value = await fn();
    const ms = Date.now() - startedAt;
    const tight = ms > budgetMs;
    if (tight) warnings += 1;
    console.log(
      `${tight ? WARN : PASS}${name.padEnd(30)} ${String(ms).padStart(5)}ms  ${describe(value)}` +
        (tight ? `  <- over its ${budgetMs}ms allowance (${MAX_READ_TIMEOUT_MS}ms hard limit)` : ""),
    );
    return value;
  } catch (err) {
    failures += 1;
    const message = err instanceof AppError ? err.userMessage : (err as Error).message;
    console.log(`${FAIL}${name.padEnd(30)}         ${message}`);
    return null;
  }
}

/** An assertion about the shape of what came back, rather than a timing. */
function check(name: string, ok: boolean, detail: string): void {
  if (!ok) failures += 1;
  console.log(`${ok ? PASS : FAIL}${name.padEnd(30)}         ${detail}`);
}

async function main(): Promise<void> {
  console.log("Liner Notes — verifying the live database\n");

  const health = await checkHealth();
  if (!health.ok) {
    console.error(`Cannot reach the database: ${health.message}`);
    if (health.hint) console.error(health.hint);
    process.exitCode = 1;
    return;
  }
  console.log(`${PASS}${"connection".padEnd(30)} ${String(health.latencyMs).padStart(5)}ms\n`);

  const stats = await step(
    "graph stats",
    () => getGraphStats(),
    (value) =>
      value
        ? `${value.artists} artists, ${value.recordings} recordings, ${value.credits} credits, ${value.genres} genres`
        : "no rows",
  );

  if (!stats || stats.artists === 0) {
    console.error("\nThe database is empty. Run `npm run seed` first.");
    process.exitCode = 1;
    return;
  }

  // The derived layer the whole application now reads. An instance loaded by
  // an older seed script passes every check above this line and none below it.
  const model = await step(
    "derived model",
    () => getModelHealth(),
    (value) =>
      value
        ? `${value.collaborationEdges} COLLABORATED_WITH, ${value.linkedArtists}/${value.artists} artists linked, ${value.scenedArtists} with a scene`
        : "no rows",
  );

  if (model) {
    check(
      "  collaboration edges exist",
      model.collaborationEdges > 0,
      model.collaborationEdges > 0
        ? `${model.collaborationEdges} edges`
        : "none — this database predates the materialised model. Run `npm run seed`.",
    );
    check(
      "  artists are linked",
      model.linkedArtists > 0 && model.linkedArtists === model.artists,
      `${model.linkedArtists}/${model.artists} have collaboratorCount > 0` +
        (model.linkedArtists < model.artists
          ? ` — ${model.artists - model.linkedArtists} isolated, they can never appear in a path`
          : ""),
    );
    check(
      "  scenes are derived",
      model.scenedArtists > 0,
      `${model.scenedArtists} artists have a non-zero genreSpan`,
    );
  }

  const featured = await step(
    "featured artists",
    () => getFeaturedArtists(5),
    (value) => value.map((artist) => artist.name).join(", ") || "none",
  );

  // Everything below is anchored to a real, well-connected artist so the
  // traversals have something to chew on.
  const subject = featured?.[0];
  if (!subject) {
    console.error("\nNo seed artists found — was the database seeded from data/graph.json?");
    process.exitCode = 1;
    return;
  }
  console.log(`\n  subject: ${subject.name}\n`);

  await step(
    "search",
    () => searchArtists(subject.name.slice(0, 4)),
    (value) => `${value.length} matches, first "${value[0]?.name ?? "—"}"`,
  );

  await step(
    "artist profile",
    () => getArtistProfile(subject.mbid),
    (value) =>
      value
        ? `${value.recordingCount} recordings, ${value.collaboratorCount} collaborators, genres: ${value.genres.slice(0, 3).join("/") || "none"}`
        : "not found",
  );

  const collaborators = await step(
    "collaborators (credit graph)",
    () => getCollaborators(subject.mbid, 10),
    (value) => `${value.length} found, closest "${value[0]?.artist.name ?? "—"}" (${value[0]?.sharedCount ?? 0} shared)`,
  );

  await step(
    "neighbourhood + links",
    () => getNeighbourhood(subject.mbid, 20),
    (value) => `${value?.ring.length ?? 0} in ring, ${value?.links.length ?? 0} links between them`,
  );

  const recordingMbid = collaborators?.[0]?.sharedExamples[0]?.mbid;
  if (recordingMbid) {
    await step(
      "recording credits",
      () => getRecording(recordingMbid),
      (value) => `"${value?.recording.title ?? "—"}" with ${value?.credits.length ?? 0} credits`,
    );
  }

  // The flagship multi-hop query. Two artists two steps apart are guaranteed to
  // have a path; a distant pair proves the traversal actually searches.
  const distant = await getFeaturedArtists(14);
  const target = distant.find((artist) => artist.mbid !== subject.mbid);
  if (target) {
    await step(
      "shortest path (multi-hop)",
      () => findCollaborationPath(subject.mbid, target.mbid, DEFAULT_PATH_DEPTH),
      (value) =>
        value
          ? `${subject.name} → ${target.name} in ${value.degrees} degree(s), ${value.edges.length} collaboration edge(s)`
          : `no path within ${DEFAULT_PATH_DEPTH} collaborations between ${subject.name} and ${target.name}`,
      PATH_BUDGET_MS,
    );
  }

  // A pair that is connected by construction: the subject and the collaborator
  // they share the most recordings with. This one must always find a path, so
  // it is where the path *contract* is asserted rather than just exercised.
  const nearest = collaborators?.[0]?.artist;
  if (nearest) {
    const known = await step(
      `default depth (${DEFAULT_PATH_DEPTH})`,
      // Called with no depth argument on purpose: this is the code path a
      // request with no `?depth=` takes, which used to 400 against its own
      // validator.
      () => findCollaborationPath(subject.mbid, nearest.mbid),
      (value) =>
        value
          ? `${subject.name} → ${nearest.name} in ${value.degrees} degree(s)`
          : "NO PATH — the two share a credit, so this must not happen",
      PATH_BUDGET_MS,
    );

    if (known) {
      check(
        "  path is artists only",
        known.nodes.every((node) => Boolean(node.mbid && node.name)) &&
          known.nodes[0]?.mbid === subject.mbid &&
          known.nodes[known.nodes.length - 1]?.mbid === nearest.mbid,
        `${known.nodes.length} nodes, all named artists, correct endpoints`,
      );
      check(
        "  degrees == collaborations",
        known.degrees === known.edges.length && known.nodes.length === known.edges.length + 1,
        `${known.degrees} degree(s), ${known.edges.length} edge(s), ${known.nodes.length} node(s)`,
      );

      const phrases = known.edges.map(collaborationPhrase);
      const broken = phrases.filter(
        (phrase) => !phrase.trim() || /undefined|null|NaN/.test(phrase),
      );
      check(
        "  edges narrate themselves",
        phrases.length > 0 && broken.length === 0,
        broken.length === 0 ? `e.g. ${phrases[0]}` : `broken: ${broken.join(" | ")}`,
      );
      check(
        "  edges carry evidence",
        known.edges.every((edge) => edge.sharedCount >= 1),
        `shared counts: ${known.edges.map((edge) => edge.sharedCount).join(", ")}`,
      );
    }
  } else {
    check("default depth", false, "no collaborator to test a known-connected pair against");
  }

  await step(
    "sole connectors",
    () => getSoleConnectors(subject.mbid),
    (value) =>
      value.length > 0
        ? `top: ${value[0].artist.name} unlocks ${value[0].unlockedCount}`
        : "none — every second-degree link has more than one route",
  );

  await step(
    "near misses",
    () => getNearMisses(subject.mbid),
    (value) =>
      value.length > 0
        ? `top: ${value[0].artist.name} (${value[0].mutualCount} mutual)`
        : "none",
  );

  await step(
    "scene bridges",
    () => getSceneBridges(5),
    (value) =>
      value.length > 0 ? `top: ${value[0].artist.name} spans ${value[0].genreSpan} genres` : "none",
  );

  await step(
    "most connected",
    () => getMostConnected(5),
    (value) =>
      value.length > 0
        ? `top: ${value[0].artist.name} (${value[0].collaboratorCount} collaborators)`
        : "none",
  );

  console.log(
    failures === 0
      ? "\nAll checks passed."
      : `\n${failures} check${failures === 1 ? "" : "s"} failed — see above.`,
  );
  if (warnings > 0) {
    console.log(
      `${warnings} quer${warnings === 1 ? "y" : "ies"} exceeded its allowance — ` +
        `${HEADROOM_MS}ms for page queries, ${PATH_BUDGET_MS}ms for the path search.`,
    );
  }
  if (failures > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error("\nVerification failed:", err);
    process.exitCode = 1;
  })
  .finally(closeDriver);
