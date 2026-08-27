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

import { checkHealth, closeDriver } from "../src/lib/db";
import { AppError } from "../src/lib/errors";
import {
  findCollaborationPath,
  getArtistProfile,
  getCollaborators,
  getFeaturedArtists,
  getGraphStats,
  getMostConnected,
  getNearMisses,
  getNeighbourhood,
  getRecording,
  getSceneBridges,
  getSoleConnectors,
  searchArtists,
} from "../src/lib/services";

const PASS = "  ok  ";
const FAIL = " fail ";
let failures = 0;

async function step<T>(name: string, fn: () => Promise<T>, describe: (value: T) => string): Promise<T | null> {
  const startedAt = Date.now();
  try {
    const value = await fn();
    const ms = Date.now() - startedAt;
    console.log(`${PASS}${name.padEnd(30)} ${String(ms).padStart(5)}ms  ${describe(value)}`);
    return value;
  } catch (err) {
    failures += 1;
    const message = err instanceof AppError ? err.userMessage : (err as Error).message;
    console.log(`${FAIL}${name.padEnd(30)}         ${message}`);
    return null;
  }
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
    "collaborators (2 hops)",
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
      () => findCollaborationPath(subject.mbid, target.mbid, 8),
      (value) =>
        value
          ? `${subject.name} → ${target.name} in ${value.degrees} degrees (${value.hops} hops)`
          : `no path within 4 collaborations between ${subject.name} and ${target.name}`,
    );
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
      ? "\nAll queries returned successfully."
      : `\n${failures} quer${failures === 1 ? "y" : "ies"} failed — see above.`,
  );
  if (failures > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error("\nVerification failed:", err);
    process.exitCode = 1;
  })
  .finally(closeDriver);
