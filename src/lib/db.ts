import neo4j, { type Driver, type Integer, type RecordShape } from "neo4j-driver";

import { readDbConfig } from "./env";
import { AppError, toAppError } from "./errors";

/**
 * The CognoDB access layer.
 *
 * CognoDB speaks openCypher over Bolt, so we use the official Neo4j driver
 * directly. Everything in the app goes through this module, which gives us one
 * place to own three things:
 *
 *   1. Connection lifetime. The driver holds a connection pool and is designed
 *      to be created once per process, never per request.
 *   2. Parameterisation. `readQuery` takes Cypher and a params object as
 *      separate arguments; there is no code path in this app that interpolates
 *      a value into a query string.
 *   3. Failure translation. Driver errors become `AppError`s so callers can
 *      render a meaningful state instead of a stack trace.
 *
 * This module is imported only by Server Components, route handlers and the
 * CLI scripts. It is never reachable from a Client Component, so the password
 * cannot end up in the browser bundle.
 */

/**
 * Next.js reloads modules on every edit in development, and serverless
 * platforms may reuse a warm process across invocations. Caching the driver on
 * `globalThis` keeps us to a single pool in both cases — on the free c0
 * instance (200 connections) leaking a pool per reload would exhaust the
 * instance quickly.
 */
const globalForDriver = globalThis as unknown as { __linerNotesDriver?: Driver };

export function getDriver(): Driver {
  if (globalForDriver.__linerNotesDriver) return globalForDriver.__linerNotesDriver;

  let config;
  try {
    config = readDbConfig();
  } catch (err) {
    throw AppError.notConfigured(err);
  }

  const driver = neo4j.driver(
    config.uri,
    neo4j.auth.basic(config.user, config.password),
    {
      userAgent: "liner-notes/1.0",
      // The free tier is a small instance shared with the seed script; a large
      // pool would be wasted capacity and slower to fail when it is down.
      maxConnectionPoolSize: 10,
      connectionAcquisitionTimeout: 10_000,
      connectionTimeout: 10_000,
      maxTransactionRetryTime: 8_000,
      // Counts and years comfortably fit in a JS number, and returning plain
      // numbers keeps the API responses JSON-serialisable without a bespoke
      // Integer codec on every field.
      disableLosslessIntegers: true,
    },
  );

  globalForDriver.__linerNotesDriver = driver;
  return driver;
}

export type QueryParams = Record<string, unknown>;

/**
 * Wraps a JavaScript number as a Cypher integer.
 *
 * Every JS number crosses the wire as a Cypher Float, and Cypher rejects a
 * Float where it wants an Integer — `LIMIT $limit` with `limit: 5` fails with
 * "'5.0' is not a valid value". Anything used as a `LIMIT`, a `SKIP`, or
 * compared against an integer property goes through here.
 */
export function asInt(value: number): Integer {
  return neo4j.int(Math.trunc(value));
}

/**
 * Ceiling for any interactive read.
 *
 * Chosen to sit *below* the host's function timeout rather than above it. On a
 * serverless platform a query that outlives the function is killed by the
 * platform, and the visitor gets its generic 504 instead of this app's "that
 * query took too long" state, with its explanation and a way forward. Failing
 * first, on our own terms, is worth more than the extra seconds.
 *
 * For scale: the slowest query in the app measures ~280ms on the full dataset,
 * so this is a backstop against pathology, not a budget anything runs near.
 */
export const MAX_READ_TIMEOUT_MS = 9_000;

type ReadOptions = {
  /** Server-side transaction timeout. Clamped to `MAX_READ_TIMEOUT_MS`. */
  timeoutMs?: number;
};

/**
 * Runs a read-only, parameterised Cypher query and maps each record.
 *
 * `cypher` is always a static string constant from `src/cypher`; every value
 * that varies at runtime arrives through `params`. That is what keeps user
 * input — artist names typed into a search box — from ever being parsed as
 * query text.
 */
export async function readQuery<T>(
  cypher: string,
  params: QueryParams,
  map: (record: RecordShape) => T,
  options: ReadOptions = {},
): Promise<T[]> {
  const driver = getDriver();
  const { database } = readDbConfig();

  try {
    const { records } = await driver.executeQuery(cypher, params, {
      routing: neo4j.routing.READ,
      ...(database ? { database } : {}),
      transactionConfig: {
        timeout: Math.min(options.timeoutMs ?? MAX_READ_TIMEOUT_MS, MAX_READ_TIMEOUT_MS),
      },
    });
    return records.map((record) => map(record.toObject()));
  } catch (err) {
    throw toAppError(err);
  }
}

/** Convenience wrapper for queries that return at most one row. */
export async function readOne<T>(
  cypher: string,
  params: QueryParams,
  map: (record: RecordShape) => T,
  options: ReadOptions = {},
): Promise<T | null> {
  const rows = await readQuery(cypher, params, map, options);
  return rows[0] ?? null;
}

/**
 * Runs a parameterised write in a managed transaction.
 *
 * Only the seed script uses this — the web application is read-only, which is
 * why nothing under `src/app` imports it. Managed transactions give us the
 * driver's automatic retry on transient failures, which matters on a shared
 * free-tier instance where a write can lose a leadership race.
 */
export async function writeQuery<T = unknown>(
  cypher: string,
  params: QueryParams = {},
  options: ReadOptions = {},
): Promise<T[]> {
  const driver = getDriver();
  const { database } = readDbConfig();

  try {
    const { records } = await driver.executeQuery(cypher, params, {
      routing: neo4j.routing.WRITE,
      ...(database ? { database } : {}),
      // Writes run from the CLI seed script, never from a request, so they are
      // not subject to any function timeout and keep a generous budget.
      transactionConfig: { timeout: options.timeoutMs ?? 60_000 },
    });
    return records.map((record) => record.toObject() as T);
  } catch (err) {
    const appError = toAppError(err);
    // The generic timeout hint is written for someone running a search. A
    // write that times out means the batch was too big for the instance, which
    // is a different problem with a different answer.
    if (appError.kind === "timeout") {
      throw AppError.timeout(
        err,
        "The batch was too large for this instance. The loader will retry with a smaller one.",
      );
    }
    throw appError;
  }
}

export type HealthStatus =
  | { ok: true; latencyMs: number }
  | { ok: false; kind: string; message: string; hint?: string };

/**
 * Cheap liveness probe used by the header indicator and `/api/health`.
 *
 * Deliberately does not throw: the whole point is to report the failure, and
 * the UI degrades to a banner rather than an error page when the database is
 * down.
 */
export async function checkHealth(): Promise<HealthStatus> {
  const startedAt = Date.now();
  try {
    await readQuery("RETURN 1 AS ok", {}, (r) => r.ok, { timeoutMs: 5_000 });
    return { ok: true, latencyMs: Date.now() - startedAt };
  } catch (err) {
    const appError = toAppError(err);
    return {
      ok: false,
      kind: appError.kind,
      message: appError.userMessage,
      hint: appError.publicHint,
    };
  }
}

/** Closes the pool. Used by the CLI scripts; the web app keeps the driver warm. */
export async function closeDriver(): Promise<void> {
  const driver = globalForDriver.__linerNotesDriver;
  if (!driver) return;
  globalForDriver.__linerNotesDriver = undefined;
  await driver.close();
}
