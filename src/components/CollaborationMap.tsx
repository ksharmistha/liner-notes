"use client";

import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import type { Neighbourhood } from "@/lib/types";

type Node = SimulationNodeDatum & {
  id: string;
  name: string;
  weight: number;
  isRoot: boolean;
};

type Link = SimulationLinkDatum<Node> & { weight: number };

const VIEW_W = 880;
const VIEW_H = 560;
/** Ticks run to completion before the first paint — a settled layout, no jitter. */
const TICKS = 320;

function radiusFor(node: Node): number {
  if (node.isRoot) return 13;
  return 5 + Math.min(9, Math.sqrt(node.weight) * 2.4);
}

/**
 * A force-directed view of one artist's immediate collaborators.
 *
 * The layout is computed once, synchronously, and then rendered as static SVG.
 * Running the simulation to convergence before painting avoids both the
 * scattering animation (which reads as noise, and which `prefers-reduced-motion`
 * users should not be shown anyway) and 300 React re-renders.
 *
 * What the picture is meant to show: node size is how many recordings that
 * person shares with the artist at the centre, and the lines *between* outer
 * nodes are collaborations that do not involve the centre at all. Those are the
 * ones worth looking at — they are the difference between a list of features
 * and an actual scene.
 */
export function CollaborationMap({ data }: { data: Neighbourhood }) {
  const router = useRouter();
  const [hovered, setHovered] = useState<string | null>(null);
  const [layout, setLayout] = useState<{ nodes: Node[]; links: Link[] } | null>(null);

  const source = useMemo(() => {
    const nodes: Node[] = [
      { id: data.root.mbid, name: data.root.name, weight: 0, isRoot: true },
      ...data.ring.map((entry) => ({
        id: entry.artist.mbid,
        name: entry.artist.name,
        weight: entry.weight,
        isRoot: false,
      })),
    ];
    const ids = new Set(nodes.map((node) => node.id));
    const links: Link[] = data.links
      .filter((link) => ids.has(link.source) && ids.has(link.target))
      .map((link) => ({ source: link.source, target: link.target, weight: link.weight }));
    return { nodes, links };
  }, [data]);

  useEffect(() => {
    const nodes = source.nodes.map((node) => ({ ...node }));
    const links = source.links.map((link) => ({ ...link }));

    const simulation = forceSimulation(nodes)
      .force(
        "link",
        forceLink<Node, Link>(links)
          .id((node) => node.id)
          // Stronger shared history pulls two people closer together.
          .distance((link) => 150 - Math.min(70, link.weight * 9))
          .strength((link) => Math.min(1, 0.16 + link.weight * 0.04)),
      )
      .force("charge", forceManyBody<Node>().strength((node) => (node.isRoot ? -1400 : -420)))
      .force("collide", forceCollide<Node>().radius((node) => radiusFor(node) + 20))
      .force("center", forceCenter(0, 0))
      .stop();

    simulation.tick(TICKS);

    // Scale the cloud to fill the frame.
    //
    // Scaling by the full bounding box is the obvious approach and it looks
    // bad: one loosely-attached collaborator drifts far from the cluster, the
    // box stretches to reach them, and everyone else is squeezed into an
    // unreadable knot in the middle. So the scale is set by the 88th
    // percentile of distance-from-centre — the bulk of the network fills the
    // frame — and the handful of outliers past that are clamped to the edge
    // rather than being allowed to dictate the zoom.
    const padding = 52;
    const centreX = nodes.reduce((sum, node) => sum + (node.x ?? 0), 0) / nodes.length;
    const centreY = nodes.reduce((sum, node) => sum + (node.y ?? 0), 0) / nodes.length;

    for (const node of nodes) {
      node.x = (node.x ?? 0) - centreX;
      node.y = (node.y ?? 0) - centreY;
    }

    const sortedX = nodes.map((node) => Math.abs(node.x ?? 0)).sort((a, b) => a - b);
    const sortedY = nodes.map((node) => Math.abs(node.y ?? 0)).sort((a, b) => a - b);
    const percentile = (values: number[]) =>
      Math.max(1, values[Math.min(values.length - 1, Math.floor(values.length * 0.88))] ?? 1);

    const halfW = VIEW_W / 2 - padding;
    const halfH = VIEW_H / 2 - padding;
    const scale = Math.min(halfW / percentile(sortedX), halfH / percentile(sortedY), 6);

    for (const node of nodes) {
      node.x = Math.max(-halfW, Math.min(halfW, (node.x ?? 0) * scale));
      node.y = Math.max(-halfH, Math.min(halfH, (node.y ?? 0) * scale));
    }

    setLayout({ nodes, links });
  }, [source]);

  if (!layout) {
    return <div className="skeleton h-[380px] w-full rounded-lg" aria-hidden />;
  }

  // Which nodes get a permanent label.
  //
  // Two rules, in order. Strongest connections first, so the names that appear
  // are the ones that matter. Then an actual collision check: a label is only
  // drawn if its box does not overlap one already placed. Ranking alone is not
  // enough — in a tight cluster the top ten names land on top of each other,
  // which is worse than showing five. Everything else names itself on hover.
  const labelled = new Set<string>();
  const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

  for (const node of [...layout.nodes].sort(
    (a, b) => Number(b.isRoot) - Number(a.isRoot) || b.weight - a.weight,
  )) {
    const fontSize = node.isRoot ? 16 : 12;
    // Cheap proxy for text width; exact metrics would need a canvas measure.
    const halfWidth = (node.name.length * fontSize * 0.5) / 2;
    const cx = node.x ?? 0;
    const cy = (node.y ?? 0) - radiusFor(node) - 8;
    const box = {
      x1: cx - halfWidth,
      y1: cy - fontSize,
      x2: cx + halfWidth,
      y2: cy + 4,
    };

    const overlaps = placed.some(
      (other) => box.x1 < other.x2 && box.x2 > other.x1 && box.y1 < other.y2 && box.y2 > other.y1,
    );
    // The centre is always labelled, overlap or not.
    if (overlaps && !node.isRoot) continue;

    labelled.add(node.id);
    placed.push(box);
    if (placed.length >= 14) break;
  }
  const isDimmed = (id: string) => {
    if (!hovered) return false;
    if (id === hovered) return false;
    return !layout.links.some((link) => {
      const a = (link.source as Node).id;
      const b = (link.target as Node).id;
      return (a === hovered && b === id) || (b === hovered && a === id);
    });
  };

  return (
    <figure className="m-0">
      <svg
        viewBox={`${-VIEW_W / 2} ${-VIEW_H / 2} ${VIEW_W} ${VIEW_H}`}
        className="h-auto w-full touch-none select-none"
        role="img"
        aria-label={`Collaboration map for ${data.root.name}, showing ${data.ring.length} direct collaborators and ${layout.links.length} connections between them.`}
      >
        <g>
          {layout.links.map((link, index) => {
            const a = link.source as Node;
            const b = link.target as Node;
            const involvesRoot = a.isRoot || b.isRoot;
            const dim = hovered ? a.id !== hovered && b.id !== hovered : false;
            return (
              <line
                key={index}
                x1={a.x ?? 0}
                y1={a.y ?? 0}
                x2={b.x ?? 0}
                y2={b.y ?? 0}
                stroke={involvesRoot ? "#e3a857" : "#4a4a58"}
                strokeOpacity={dim ? 0.08 : involvesRoot ? 0.34 : 0.5}
                strokeWidth={Math.min(3.4, 0.6 + link.weight * 0.35)}
                strokeLinecap="round"
              />
            );
          })}
        </g>

        <g>
          {layout.nodes.map((node) => {
            const r = radiusFor(node);
            const dim = isDimmed(node.id);
            const showLabel = labelled.has(node.id) || hovered === node.id;
            return (
              <g
                key={node.id}
                transform={`translate(${node.x ?? 0} ${node.y ?? 0})`}
                opacity={dim ? 0.25 : 1}
                className="cursor-pointer transition-opacity"
                onMouseEnter={() => setHovered(node.id)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => router.push(`/artist/${node.id}`)}
                onFocus={() => setHovered(node.id)}
                onBlur={() => setHovered(null)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    router.push(`/artist/${node.id}`);
                  }
                }}
                tabIndex={0}
                role="link"
                aria-label={
                  node.isRoot
                    ? `${node.name}, the artist at the centre`
                    : `${node.name}, ${node.weight} shared recording${node.weight === 1 ? "" : "s"}`
                }
              >
                <circle
                  r={r}
                  fill={node.isRoot ? "#e3a857" : "#f2efe8"}
                  fillOpacity={node.isRoot ? 1 : 0.86}
                  stroke="#0a0a0c"
                  strokeWidth={2}
                />
                {showLabel ? (
                  <text
                    y={-r - 8}
                    textAnchor="middle"
                    className="pointer-events-none"
                    fontSize={node.isRoot ? 16 : 12}
                    fill={node.isRoot ? "#f0c98a" : "#a3a1ab"}
                    stroke="#0a0a0c"
                    strokeWidth={4}
                    paintOrder="stroke"
                  >
                    {node.name}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
      </svg>

      <figcaption className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-paper-faint">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-amber" aria-hidden /> the artist
        </span>
        <span>Circle size = recordings shared with them</span>
        <span>Grey lines = collaborations that don&rsquo;t involve them</span>
        <span>Click any name to travel there</span>
      </figcaption>
    </figure>
  );
}
