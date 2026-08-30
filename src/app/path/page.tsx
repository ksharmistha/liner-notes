import type { Metadata } from "next";

import { PathFinder } from "@/components/PathFinder";
import { getArtistProfile } from "@/lib/services";
import { load } from "@/lib/safe";

export const metadata: Metadata = {
  title: "Connect two artists",
  description:
    "Find the shortest chain of shared recording credits between any two artists in the graph.",
};

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ from?: string; to?: string }> };

export default async function PathPage({ searchParams }: Props) {
  const { from, to } = await searchParams;

  // Either slot can be pre-filled from the URL: `?from=` when arriving from an
  // artist page, and `?from=&to=` when following a shared link to a specific
  // path, which then traces on arrival. If a lookup fails the picker simply
  // starts empty — a broken prefill should not cost the visitor the feature.
  const [fromResult, toResult] = await Promise.all([
    from ? load(() => getArtistProfile(from)) : Promise.resolve(null),
    to ? load(() => getArtistProfile(to)) : Promise.resolve(null),
  ]);
  const initialFrom = fromResult?.ok ? (fromResult.data?.artist ?? null) : null;
  const initialTo = toResult?.ok ? (toResult.data?.artist ?? null) : null;

  return (
    <div className="space-y-8">
      <header className="max-w-2xl">
        <p className="label">Multi-hop traversal</p>
        <h1 className="mt-2 font-display text-4xl leading-tight sm:text-5xl">
          Connect two artists
        </h1>
        <p className="mt-4 text-lg leading-relaxed text-paper-muted">
          Pick two people and the graph finds the shortest chain of collaborations
          between them. Each step names a recording both of them are credited on, and
          how many others they share.
        </p>
      </header>

      <PathFinder initialFrom={initialFrom} initialTo={initialTo} />
    </div>
  );
}
