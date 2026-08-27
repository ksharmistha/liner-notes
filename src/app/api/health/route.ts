import { NextResponse } from "next/server";

import { checkHealth } from "@/lib/db";

/** Never cached: the whole point is to report the connection as it is now. */
export const dynamic = "force-dynamic";

export async function GET() {
  const health = await checkHealth();
  // A failed probe is a successful report, so this stays 200 and puts the
  // outcome in the body. The client renders it either way.
  return NextResponse.json(health, {
    headers: { "cache-control": "no-store" },
  });
}
