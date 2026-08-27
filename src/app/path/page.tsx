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

type Props = { searchParams: Promise<{ from?: string }> };

export default async function PathPage({ searchParams }: Props) {
  const { from } = await searchParams;

  // Coming from an artist page, the first slot is pre-filled. If that lookup
  // fails the picker just starts empty — a broken prefill should not cost the
  // visitor the whole feature.
  const prefill = from ? await load(() => getArtistProfile(from)) : null;
  const initialFrom = prefill?.ok ? (prefill.data?.artist ?? null) : null;

  return (
    <div className="space-y-8">
      <header className="max-w-2xl">
        <p className="label">Multi-hop traversal</p>
        <h1 className="mt-2 font-display text-4xl leading-tight sm:text-5xl">
          Connect two artists
        </h1>
        <p className="mt-4 text-lg leading-relaxed text-paper-muted">
          Pick two people and the graph finds the shortest chain of shared credits
          between them. Each link is a real recording, and each step names what the
          person actually did on it.
        </p>
      </header>

      <PathFinder initialFrom={initialFrom} />
    </div>
  );
}
