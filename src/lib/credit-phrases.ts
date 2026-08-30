import type { Credit, PathEdge } from "./types";

/**
 * Turning graph rows into English.
 *
 * Two vocabularies live here because the app has two: a *credit* says what one
 * person did on one recording, and a *collaboration* says that two people were
 * on the same recording. The path view speaks the second; the recording page
 * speaks the first.
 */

/** Short label used where there is no room for a full phrase. */
export function creditLabel(credit: Pick<Credit, "kind" | "role" | "detail" | "billing">): string {
  if (credit.role === "main artist") return credit.billing === "featured" ? "featured" : "main artist";
  return credit.detail ? `${credit.role} — ${credit.detail}` : credit.role;
}

/**
 * How one collaboration step reads in a path.
 *
 * A step no longer has a role to report: the path walks the materialised
 * `COLLABORATED_WITH` edge, which says that two people worked on the same
 * record, not what either of them did on it. What the edge does carry is its
 * evidence — the recording that put them in a room together, and how many
 * others did the same — and that is what makes the step readable as a claim
 * rather than a line in a list.
 *
 * Every branch returns a complete phrase. There is no fallback that can emit a
 * bare property, which is how the old version came to render "undefined on"
 * once the underlying edge changed shape.
 */
export function collaborationPhrase(edge: PathEdge): string {
  const title = edge.viaTitle?.trim();
  const also = edge.sharedCount > 1
    ? ` (and ${edge.sharedCount - 1} more)`
    : "";

  if (!title) {
    return edge.sharedCount > 1
      ? `— collaborated on ${edge.sharedCount} recordings with —`
      : "— collaborated with —";
  }

  const year = edge.viaYear ? ` (${edge.viaYear})` : "";
  return `— collaborated on “${title}”${year}${also} with —`;
}

/**
 * The short form, for the summary line above a path.
 *
 * "two degrees" is the number people actually say, and it is now literally the
 * number of relationships in the path.
 */
export function degreeLabel(degrees: number): string {
  return `${degrees} degree${degrees === 1 ? "" : "s"} of separation`;
}
