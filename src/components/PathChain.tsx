import Link from "next/link";

import { collaborationPhrase } from "@/lib/credit-phrases";
import type { CollaborationPath } from "@/lib/types";

/**
 * Renders a collaboration path as a readable chain.
 *
 * Every node is an artist and every edge is one collaboration, which is the
 * shape of a sentence: *this person* worked with *that person* on *this
 * record*, who in turn worked with… The component's job is to not lose that as
 * it turns into markup.
 *
 * Under the previous model the path alternated Artist / Recording nodes and
 * each edge carried a credit role, so the chain needed two phrasings depending
 * on which end it was read from. The materialised `COLLABORATED_WITH` edge
 * removes that: a step always joins two people, and always reads forwards.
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
        const isEndpoint = index === 0 || index === path.nodes.length - 1;

        return (
          <li key={`${node.mbid}-${index}`} className="relative pb-6 last:pb-0">
            <span
              className={`absolute -left-7 top-2 h-3.5 w-3.5 rounded-full border-2 border-ink ${
                isEndpoint ? "bg-amber" : "bg-paper"
              }`}
              aria-hidden
            />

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

            {outgoing ? (
              <p className="mt-1 font-mono text-xs uppercase tracking-[0.12em] text-paper-faint">
                {outgoing.viaMbid ? (
                  <Link
                    href={`/recording/${outgoing.viaMbid}`}
                    className="transition-colors hover:text-paper-muted"
                  >
                    {collaborationPhrase(outgoing)}
                  </Link>
                ) : (
                  collaborationPhrase(outgoing)
                )}
              </p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
