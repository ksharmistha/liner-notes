import { NextResponse, type NextRequest } from "next/server";

import { errorResponse, requiredParam } from "@/lib/api";
import { AppError } from "@/lib/errors";
import { findCollaborationPath } from "@/lib/services";
import { PATH_DEPTHS, type PathDepth } from "@/cypher/queries";

export const dynamic = "force-dynamic";

/**
 * GET /api/path?from=<mbid>&to=<mbid>&depth=8
 *
 * `depth` is validated against a closed set before it is used, because the
 * traversal bound is part of the Cypher pattern rather than a parameter — see
 * the note on `PATH_QUERIES`. Anything outside the set is a 400, so no request
 * value ever reaches query text.
 */
export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const fromMbid = requiredParam(params, "from");
    const toMbid = requiredParam(params, "to");

    const requested = Number.parseInt(params.get("depth") ?? "8", 10);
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
