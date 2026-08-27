import Link from "next/link";

import { edgePhrase, incomingPhrase } from "@/lib/credit-phrases";
import type { CollaborationPath } from "@/lib/types";

/**
 * Renders a collaboration path as a readable chain.
 *
 * The path arrives as alternating Artist / Recording nodes with a credit on
 * every relationship, which is exactly the shape of a sentence: *this person*
 * did *this thing* on *this track*, where *that person* was the producer, and
 * so on. The component's job is to not lose that as it turns into markup.
 *
 * Credits are stored Artist → Recording, so an edge that leaves an Artist node
 * reads forwards ("produced") while an edge that leaves a Recording node
 * belongs to the artist on the far side and reads as an attribution
 * ("…where the producer is").
 */
export function PathChain({ path }: { path: CollaborationPath }) {
  return (
    <ol className="relative space-y-0 pl-7">
      <span
        className="absolute bottom-5 left-[7px] top-4 w-px bg-gradient-to-b from-amber/60 via-ink-line to-amber/60"
        aria-hidden
      />

      {path.nodes.map((node, index) => {
        const outgoing = path.edges[index];
        const isArtist = node.kind === "Artist";
        const isEndpoint = isArtist && (index === 0 || index === path.nodes.length - 1);

        const connector = outgoing
          ? isArtist
            ? edgePhrase(outgoing)
            : incomingPhrase(outgoing)
          : null;

        return (
          <li key={`${node.mbid}-${index}`} className="relative pb-6 last:pb-0">
            <span
              className={`absolute -left-7 top-2 h-3.5 w-3.5 rounded-full border-2 border-ink ${
                isArtist ? (isEndpoint ? "bg-amber" : "bg-paper") : "bg-ink-line"
              }`}
              aria-hidden
            />

            {isArtist ? (
              <Link
                href={`/artist/${node.mbid}`}
                className={`transition-colors hover:text-amber-soft ${
                  isEndpoint
                    ? "font-display text-2xl leading-tight text-amber-soft"
                    : "font-medium text-paper"
                }`}
              >
                {node.name}
              </Link>
            ) : (
              <Link
                href={`/recording/${node.mbid}`}
                className="text-paper-muted transition-colors hover:text-paper"
              >
                <span className="italic">“{node.name}”</span>
                {"year" in node && node.year ? (
                  <span className="text-paper-faint"> · {node.year}</span>
                ) : null}
              </Link>
            )}

            {connector ? (
              <p className="mt-1 font-mono text-xs uppercase tracking-[0.12em] text-paper-faint">
                {connector}
              </p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
