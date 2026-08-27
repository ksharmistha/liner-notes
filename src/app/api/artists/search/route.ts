import { NextResponse, type NextRequest } from "next/server";

import { errorResponse, intParam, requiredParam } from "@/lib/api";
import { searchArtists } from "@/lib/services";

export const dynamic = "force-dynamic";

/**
 * GET /api/artists/search?q=kendrick&limit=12
 *
 * `q` reaches Cypher as a bound parameter, never as query text — see
 * `SEARCH_ARTISTS` in `src/cypher/queries.ts`.
 */
export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const term = requiredParam(params, "q");
    const limit = intParam(params, "limit", 12, 1, 25);
    const artists = await searchArtists(term, limit);
    return NextResponse.json({ artists });
  } catch (err) {
    return errorResponse(err);
  }
}
