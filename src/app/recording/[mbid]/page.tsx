import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ArtistLink, Card, ErrorState, SectionHeading } from "@/components/ui";
import { creditLabel } from "@/lib/credit-phrases";
import { getRecording } from "@/lib/services";
import { load } from "@/lib/safe";
import type { CreditKind } from "@/lib/types";

type Params = { params: Promise<{ mbid: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { mbid } = await params;
  const result = await load(() => getRecording(mbid));
  return { title: result.ok ? (result.data?.recording.title ?? "Recording") : "Recording" };
}

/** Grouping headings, in the order a credits sleeve would print them. */
const GROUPS: Array<{ kind: CreditKind; title: string; hint: string }> = [
  { kind: "PERFORMED_ON", title: "Performed by", hint: "Heard on the recording" },
  { kind: "PRODUCED", title: "Produced by", hint: "Shaped the recording" },
  { kind: "ENGINEERED", title: "Engineered by", hint: "Captured the recording" },
];

function formatDuration(seconds: number | null): string | null {
  if (!seconds) return null;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export default async function RecordingPage({ params }: Params) {
  const { mbid } = await params;
  const result = await load(() => getRecording(mbid));

  if (!result.ok) {
    return <ErrorState title={result.error.userMessage} hint={result.error.publicHint} />;
  }
  if (!result.data) notFound();

  const { recording, credits } = result.data;
  const duration = formatDuration(recording.lengthSec);

  return (
    <div className="space-y-10">
      <header>
        <p className="label">Recording</p>
        <h1 className="mt-2 font-display text-4xl leading-tight sm:text-5xl">
          {recording.title}
        </h1>
        <p className="mt-2 text-paper-muted">
          {[recording.year, duration, `${credits.length} credits`].filter(Boolean).join(" · ")}
        </p>
      </header>

      <div className="grid gap-5 md:grid-cols-3">
        {GROUPS.map((group) => {
          const rows = credits.filter((credit) => credit.kind === group.kind);
          return (
            <Card key={group.kind}>
              <SectionHeading title={group.title} hint={group.hint} />
              {rows.length > 0 ? (
                <ul className="space-y-2.5">
                  {rows.map((credit, index) => (
                    <li key={`${credit.artist.mbid}-${index}`}>
                      <ArtistLink artist={credit.artist} />
                      <span className="block text-xs text-paper-faint">{creditLabel(credit)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-paper-faint">Nobody credited in this role.</p>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
