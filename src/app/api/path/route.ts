import { NextResponse, type NextRequest } from "next/server";

import { errorResponse, requiredParam } from "@/lib/api";
import { AppError } from "@/lib/errors";
import { findCollaborationPath } from "@/lib/services";
import { DEFAULT_PATH_DEPTH, PATH_DEPTHS, type PathDepth } from "@/cypher/queries";

export const dynamic = "force-dynamic";

/**
 * GET /api/path?from=<mbid>&to=<mbid>&depth=4
 *
 * `depth` is validated against a closed set before it is used, because the
 * traversal bound is part of the Cypher pattern rather than a parameter — see
 * the note on `PATH_QUERIES`. Anything outside the set is a 400, so no request
 * value ever reaches query text.
 *
 * The default comes from `DEFAULT_PATH_DEPTH`, the same constant the client
 * seeds its dropdown from and a member of `PATH_DEPTHS` by construction. A
 * hardcoded default here is how an omitted `depth` previously 400'd against
 * its own validator.
 */
export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const fromMbid = requiredParam(params, "from");
    const toMbid = requiredParam(params, "to");

    const raw = params.get("depth");
    const requested = raw === null ? DEFAULT_PATH_DEPTH : Number.parseInt(raw, 10);
    if (!PATH_DEPTHS.includes(requested as PathDepth)) {
      throw AppError.badRequest(
        `"depth" must be one of ${PATH_DEPTHS.join(", ")}.`,
      );
    }

    const path = await findCollaborationPath(fromMbid, toMbid, requested as PathDepth);
    return NextResponse.json({ path });
  } catch (err) {
    return errorResponse(err);
  }
}
