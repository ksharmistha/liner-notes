/**
 * A very small MusicBrainz WS/2 client.
 *
 * Two things matter here and both are policy, not preference:
 *
 *  - MusicBrainz asks automated clients to average no more than one request a
 *    second and to identify themselves with a real User-Agent. `request()`
 *    serialises every call through a single queue with a fixed delay, so the
 *    rate limit holds no matter how many callers there are.
 *  - Responses are cached to disk. A full crawl is thousands of requests and
 *    the better part of an hour; the cache means an interrupted run resumes
 *    instead of starting over, and re-running the script is free.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const API_ROOT = "https://musicbrainz.org/ws/2";
/**
 * Resolved per call rather than snapshotted at module load.
 *
 * A crawl runs for the better part of an hour, and a constant captured at
 * startup keeps pointing at the old location if the project directory is moved
 * or renamed underneath it — at which point every cache write fails with
 * ENOENT and the crawl silently degrades to uncached, un-tagged results.
 */
const cacheDir = () => path.join(process.cwd(), "data", ".cache");

/** MusicBrainz asks for <= 1 req/sec sustained. 1100ms leaves headroom for clock drift. */
const MIN_REQUEST_INTERVAL_MS = 1100;
const MAX_ATTEMPTS = 4;

const contact = process.env.MUSICBRAINZ_CONTACT?.trim() || "anonymous@example.com";
const USER_AGENT = `liner-notes/1.0 ( ${contact} )`;

let cacheReady: Promise<void> | null = null;
/** Serialises all outbound requests; each link in the chain waits out the interval. */
let requestChain: Promise<unknown> = Promise.resolve();

const stats = { cacheHits: 0, networkCalls: 0, retries: 0, cacheMisses: 0 };

/**
 * Cache-only mode.
 *
 * With this on, a cache miss resolves to `null` instead of going to the
 * network. It exists so a dataset can be rebuilt from whatever has already
 * been fetched — useful while a long crawl is still running, and useful for
 * reproducing a build with no network at all.
 */
let offline = false;

export function setOffline(value: boolean): void {
  offline = value;
}

export function getStats() {
  return { ...stats };
}

function cachePathFor(url: string): string {
  const digest = createHash("sha1").update(url).digest("hex");
  return path.join(cacheDir(), `${digest}.json`);
}

async function ensureCacheDir(): Promise<void> {
  cacheReady ??= mkdir(cacheDir(), { recursive: true }).then(() => undefined);
  return cacheReady;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetches a WS/2 path, using the disk cache when possible.
 *
 * Retries on 503 (MusicBrainz's rate-limit response) with exponential backoff.
 * A 404 resolves to `null` rather than throwing — a missing artist is a normal
 * outcome of following credits, not a failure of the crawl.
 */
export async function request<T>(pathname: string, query: Record<string, string>): Promise<T | null> {
  const params = new URLSearchParams({ ...query, fmt: "json" });
  const url = `${API_ROOT}/${pathname}?${params.toString()}`;

  await ensureCacheDir();
  const cacheFile = cachePathFor(url);

  try {
    const cached = await readFile(cacheFile, "utf8");
    stats.cacheHits += 1;
    return JSON.parse(cached) as T;
  } catch {
    // Cache miss is the normal path on a first run.
  }

  if (offline) {
    stats.cacheMisses += 1;
    return null;
  }

  const result = requestChain.then(async () => {
    await sleep(MIN_REQUEST_INTERVAL_MS);

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      let response: Response;
      try {
        response = await fetch(url, {
          headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
          signal: AbortSignal.timeout(30_000),
        });
      } catch (err) {
        if (attempt === MAX_ATTEMPTS) throw err;
        stats.retries += 1;
        await sleep(attempt * 2000);
        continue;
      }

      if (response.status === 404) return null;

      if (response.status === 503 || response.status === 429) {
        if (attempt === MAX_ATTEMPTS) {
          throw new Error(`MusicBrainz kept rate-limiting ${url}`);
        }
        stats.retries += 1;
        await sleep(attempt * 3000);
        continue;
      }

      if (!response.ok) {
        throw new Error(`MusicBrainz ${response.status} for ${url}`);
      }

      stats.networkCalls += 1;
      const body = (await response.json()) as T;
      await writeFile(cacheFile, JSON.stringify(body), "utf8");
      return body;
    }

    throw new Error(`Exhausted retries for ${url}`);
  });

  // Keep the chain alive even when this particular call rejects, so one
  // failure does not wedge every queued request behind it.
  requestChain = result.catch(() => undefined);
  return (await result) as T | null;
}

// --- Response shapes (only the fields the crawler actually reads) ---

export type MbArtistRef = {
  id: string;
  name: string;
  "sort-name"?: string;
  type?: string | null;
  country?: string | null;
  disambiguation?: string;
};

export type MbTag = { name: string; count: number };

export type MbRelation = {
  type: string;
  direction?: string;
  attributes?: string[];
  begin?: string | null;
  end?: string | null;
  artist?: MbArtistRef;
};

export type MbArtist = MbArtistRef & {
  "life-span"?: { begin?: string | null; end?: string | null; ended?: boolean };
  area?: { name?: string } | null;
  "begin-area"?: { name?: string } | null;
  tags?: MbTag[];
  relations?: MbRelation[];
};

export type MbArtistCredit = {
  name: string;
  joinphrase?: string;
  artist: MbArtistRef;
};

export type MbRecording = {
  id: string;
  title: string;
  length?: number | null;
  disambiguation?: string;
  "first-release-date"?: string;
  "artist-credit"?: MbArtistCredit[];
  relations?: MbRelation[];
};

export type MbRecordingBrowse = {
  "recording-count": number;
  "recording-offset": number;
  recordings: MbRecording[];
};

export type MbArtistSearch = {
  artists: Array<MbArtist & { score: number }>;
};

// --- Endpoint helpers ---

export function searchArtist(name: string): Promise<MbArtistSearch | null> {
  return request<MbArtistSearch>("artist", { query: `artist:"${name}"`, limit: "5" });
}

export function getArtist(mbid: string): Promise<MbArtist | null> {
  return request<MbArtist>(`artist/${mbid}`, { inc: "tags+artist-rels" });
}

export function browseRecordings(
  artistMbid: string,
  offset: number,
  limit = 100,
): Promise<MbRecordingBrowse | null> {
  return request<MbRecordingBrowse>("recording", {
    artist: artistMbid,
    inc: "artist-credits+artist-rels",
    limit: String(limit),
    offset: String(offset),
  });
}
