import { NextResponse } from "next/server";

import { AppError, toAppError } from "./errors";

/**
 * Turns any thrown value into a JSON response the client can act on.
 *
 * The body carries a machine-readable `kind` alongside the human-readable
 * message, so the UI can tell "the database is down" apart from "you asked for
 * something that does not exist" without parsing prose. Unexpected errors are
 * logged in full server-side and reported in general terms to the client.
 */
export function errorResponse(err: unknown): NextResponse {
  const appError = toAppError(err);

  if (appError.kind === "query_failed" || appError.kind === "unavailable") {
    console.error(`[api] ${appError.kind}:`, appError.cause ?? appError);
  }

  return NextResponse.json(
    { error: true, kind: appError.kind, message: appError.userMessage, hint: appError.publicHint },
    { status: appError.status },
  );
}

/** Reads a required query parameter, or fails with a 400 that names it. */
export function requiredParam(params: URLSearchParams, name: string): string {
  const value = params.get(name)?.trim();
  if (!value) throw AppError.badRequest(`Missing required parameter "${name}".`);
  return value;
}

/** Reads an integer parameter, clamped into a sane range. */
export function intParam(
  params: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = params.get(name);
  if (raw === null) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
