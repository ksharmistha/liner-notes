/**
 * The graph schema, drawn.
 *
 * Inline SVG rather than an image so it stays sharp, scales with the layout and
 * is readable to a screen reader through the description below it. The same
 * diagram appears in the README.
 */

const NODE_FILL = "#121216";
const NODE_STROKE = "#26262f";
const INK = "#0a0a0c";
const TEXT = "#f2efe8";
const MUTED = "#a3a1ab";
const FAINT = "#6e6c78";
const AMBER = "#e3a857";

function NodeBox({
  x,
  y,
  width,
  height,
  label,
  properties,
  accent = false,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  properties: string[];
  accent?: boolean;
}) {
  return (
    <g>
      <rect
        x={x}
        y={y}
        width={width}
        height={height}
        rx={12}
        fill={NODE_FILL}
        stroke={accent ? AMBER : NODE_STROKE}
        strokeWidth={accent ? 1.5 : 1}
      />
      <text
        x={x + 16}
        y={y + 27}
        fill={accent ? AMBER : TEXT}
        fontSize={15}
        fontFamily="ui-monospace, monospace"
        fontWeight={600}
      >
        {label}
      </text>
      <line
        x1={x + 16}
        y1={y + 38}
        x2={x + width - 16}
        y2={y + 38}
        stroke={NODE_STROKE}
        strokeWidth={1}
      />
      {properties.map((property, index) => (
        <text
          key={property}
          x={x + 16}
          y={y + 58 + index * 17}
          fill={MUTED}
          fontSize={12}
          fontFamily="ui-monospace, monospace"
        >
          {property}
        </text>
      ))}
    </g>
  );
}

function EdgeLabel({ x, y, text }: { x: number; y: number; text: string }) {
  return (
    <text
      x={x}
      y={y}
      fill={AMBER}
      fontSize={11.5}
      fontFamily="ui-monospace, monospace"
      textAnchor="middle"
      stroke={INK}
      strokeWidth={4}
      paintOrder="stroke"
    >
      {text}
    </text>
  );
}

export function DataModelDiagram() {
  return (
    <figure className="m-0">
      <svg
        viewBox="0 0 880 470"
        className="h-auto w-full"
        role="img"
        aria-label="Graph schema: an Artist node connects to a Recording node by three relationship types — PERFORMED_ON, PRODUCED and ENGINEERED — connects to a Genre node by TAGGED_AS, and connects to another Artist by MEMBER_OF and by the derived COLLABORATED_WITH edge, which carries a shared-recording count and one representative recording."
      >
        <defs>
          <marker
            id="arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill={AMBER} />
          </marker>
        </defs>

        {/* MEMBER_OF — the one relationship that joins two artists directly. */}
        <path
          d="M 120 128 C 120 60, 250 60, 250 128"
          fill="none"
          stroke={AMBER}
          strokeWidth={1.5}
          strokeOpacity={0.75}
          markerEnd="url(#arrow)"
        />
        <EdgeLabel x={185} y={72} text="MEMBER_OF" />
        <text
          x={185}
          y={88}
          fill={FAINT}
          fontSize={10.5}
          fontFamily="ui-monospace, monospace"
          textAnchor="middle"
        >
          {"{ beginYear, endYear }"}
        </text>

        {/* Artist → Recording, three ways. */}
        {[
          { y1: 175, y2: 118, label: "PERFORMED_ON", detail: "{ role, detail, billing }", ly: 128 },
          { y1: 210, y2: 152, label: "PRODUCED", detail: "{ role, detail }", ly: 176 },
          { y1: 245, y2: 186, label: "ENGINEERED", detail: "{ role, detail }", ly: 224 },
        ].map((edge) => (
          <g key={edge.label}>
            <path
              d={`M 322 ${edge.y1} C 430 ${edge.y1}, 450 ${edge.y2}, 556 ${edge.y2}`}
              fill="none"
              stroke={AMBER}
              strokeWidth={1.5}
              strokeOpacity={0.75}
              markerEnd="url(#arrow)"
            />
            <EdgeLabel x={439} y={edge.ly} text={edge.label} />
            <text
              x={439}
              y={edge.ly + 15}
              fill={FAINT}
              fontSize={10.5}
              fontFamily="ui-monospace, monospace"
              textAnchor="middle"
              stroke={INK}
              strokeWidth={4}
              paintOrder="stroke"
            >
              {edge.detail}
            </text>
          </g>
        ))}

        {/* COLLABORATED_WITH — derived by the loader, not present in the source data. */}
        <path
          d="M 120 310 C 120 400, 302 400, 302 310"
          fill="none"
          stroke={AMBER}
          strokeWidth={1.5}
          strokeOpacity={0.45}
          strokeDasharray="5 4"
          markerEnd="url(#arrow)"
        />
        <EdgeLabel x={211} y={425} text="COLLABORATED_WITH (derived)" />
        <text
          x={211}
          y={441}
          fill={FAINT}
          fontSize={10.5}
          fontFamily="ui-monospace, monospace"
          textAnchor="middle"
        >
          {"{ sharedCount, viaMbid, viaTitle, viaYear }"}
        </text>

        {/* Artist → Genre. */}
        <path
          d="M 322 285 C 430 300, 460 340, 556 340"
          fill="none"
          stroke={AMBER}
          strokeWidth={1.5}
          strokeOpacity={0.75}
          markerEnd="url(#arrow)"
        />
        <EdgeLabel x={445} y={330} text="TAGGED_AS { count }" />

        <NodeBox
          x={100}
          y={128}
          width={222}
          height={182}
          label=":Artist"
          accent
          properties={[
            "mbid  (unique)",
            "name, searchName",
            "type, country, area",
            "beginYear, endYear",
            "isSeed, creditCount",
            "collaboratorCount,",
            "genreSpan, sceneGenres",
          ]}
        />
        <NodeBox
          x={556}
          y={90}
          width={222}
          height={112}
          label=":Recording"
          properties={["mbid  (unique)", "title", "year, lengthSec"]}
        />
        <NodeBox
          x={556}
          y={300}
          width={222}
          height={78}
          label=":Genre"
          properties={["name  (unique)"]}
        />
      </svg>

      <figcaption className="mt-4 text-sm leading-relaxed text-paper-muted">
        A collaboration is defined by the two-hop pattern{" "}
        <code className="font-mono text-paper">
          (a:Artist)-[:PERFORMED_ON|PRODUCED|ENGINEERED]-&gt;(:Recording)&lt;-[…]-(b:Artist)
        </code>
        . The loader evaluates it once and stores the result as the dashed{" "}
        <code className="font-mono text-paper">COLLABORATED_WITH</code> edge, so one degree
        of separation is one relationship. Everything else in the app is that edge
        repeated, negated, or aggregated.
      </figcaption>
    </figure>
  );
}
