import { AppError, toAppError } from "./errors";

export type Loaded<T> = { ok: true; data: T } | { ok: false; error: AppError };

/**
 * Runs a data load and captures failure instead of throwing.
 *
 * Server Components use this so that one unreachable query degrades a single
 * panel rather than taking down the whole page. An artist page whose "sole
 * connectors" analysis timed out should still show the artist.
 */
export async function load<T>(fn: () => Promise<T>): Promise<Loaded<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const error = toAppError(err);
    if (error.kind !== "not_found" && error.kind !== "bad_request") {
      console.error(`[load] ${error.kind}:`, error.cause ?? error);
    }
    return { ok: false, error };
  }
}
