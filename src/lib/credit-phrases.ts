import type { Credit, PathEdge } from "./types";

/**
 * Turns a credit into English.
 *
 * The graph stores what MusicBrainz reports — a relationship type plus a role
 * and an optional detail ("instrument" + "fretless bass"). Someone reading the
 * page wants a sentence, not a tuple, and the path view in particular only
 * works if each step reads as a claim: "played fretless bass on", not
 * "PERFORMED_ON / instrument / fretless bass".
 */
export function describeCredit(credit: Pick<Credit, "kind" | "role" | "detail" | "billing">): string {
  const detail = credit.detail?.trim();

  if (credit.kind === "PRODUCED") {
    if (credit.role === "remixer") return "remixed";
    if (credit.role === "arranger") return detail ? `arranged ${detail} on` : "arranged";
    if (credit.role === "co-producer") return "co-produced";
    if (credit.role === "mix DJ") return "mixed";
    return "produced";
  }

  if (credit.kind === "ENGINEERED") {
    if (credit.role === "mixing engineer") return "mixed";
    if (credit.role === "mastering engineer") return "mastered";
    if (credit.role === "recording engineer") return "recorded";
    return "engineered";
  }

  switch (credit.role) {
    case "main artist":
      return credit.billing === "featured" ? "is featured on" : "is credited on";
    case "vocals":
      return detail ? `sang ${detail} on` : "sang on";
    case "instrument":
      return detail ? `played ${detail} on` : "played on";
    case "programming":
      return detail ? `programmed ${detail} on` : "programmed";
    case "conductor":
      return "conducted";
    default:
      return detail ? `${credit.role} (${detail}) on` : `${credit.role} on`;
  }
}

/** Short label used where there is no room for a full phrase. */
export function creditLabel(credit: Pick<Credit, "kind" | "role" | "detail" | "billing">): string {
  if (credit.role === "main artist") return credit.billing === "featured" ? "featured" : "main artist";
  return credit.detail ? `${credit.role} — ${credit.detail}` : credit.role;
}

/**
 * How a credit reads when the path arrives at the recording first.
 *
 * Credits are stored Artist → Recording, so half the steps in a path are
 * traversed backwards. "…where the vocals — background vocals is" is what you
 * get from reusing the forward label; these are the phrasings that actually
 * read as English in that position.
 */
export function incomingPhrase(credit: Pick<Credit, "kind" | "role" | "detail" | "billing">): string {
  const detail = credit.detail?.trim();

  if (credit.role === "main artist") {
    return credit.billing === "featured" ? "…which features" : "…where the main artist is";
  }

  if (credit.kind === "PERFORMED_ON") {
    switch (credit.role) {
      case "vocals":
        return detail ? `…where the ${detail} are by` : "…where the vocals are by";
      case "instrument":
        return detail ? `…where the ${detail} is played by` : "…which was played on by";
      case "programming":
        return detail ? `…where the ${detail} was programmed by` : "…which was programmed by";
      case "conductor":
        return "…which was conducted by";
      default:
        return `…where the ${credit.role} is`;
    }
  }

  if (credit.kind === "PRODUCED") {
    switch (credit.role) {
      case "remixer":
        return "…which was remixed by";
      case "arranger":
        return detail ? `…where the ${detail} was arranged by` : "…which was arranged by";
      case "co-producer":
        return "…which was co-produced by";
      default:
        return "…where the producer is";
    }
  }

  return `…where the ${credit.role} is`;
}

export function edgePhrase(edge: PathEdge): string {
  return describeCredit(edge);
}
