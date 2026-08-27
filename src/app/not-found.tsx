import Link from "next/link";

import { ArtistSearch } from "@/components/ArtistSearch";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl py-16 text-center">
      <p className="label">Nothing here</p>
      <h1 className="mt-3 font-display text-4xl">That page isn&rsquo;t in the graph.</h1>
      <p className="mt-4 text-paper-muted">
        The artist or recording you asked for isn&rsquo;t in this dataset — it&rsquo;s a
        crawled slice of MusicBrainz, not the whole thing. Try searching for someone else.
      </p>
      <div className="mt-8 text-left">
        <ArtistSearch autoFocus placeholder="Search for an artist…" />
      </div>
      <Link href="/" className="mt-8 inline-block text-sm text-amber-soft hover:underline">
        Back to the start &rarr;
      </Link>
    </div>
  );
}
