// What may be wrong with a mesh, added up over bodies.

/** Per body. Mirrors `Check` in `src-tauri/loader/src/mass.rs`. */
export interface Check {
  /** Connected pieces of surface. */
  shells: number;
  /** Edges with one triangle. */
  open: number;
  /** Edges with more than two triangles. */
  nonManifold: number;
  /** Edges whose two triangles face opposite ways. */
  flipped: number;
  /** Closed, but facing inwards. */
  insideOut: boolean;
  /** Triangles without an area, or with broken numbers, left out when loading. */
  dropped: number;
}

/** Kinds of edges in the order they are in the payload. */
export const EDGE_KINDS = ["open", "nonManifold", "flipped"] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

/** `[first number, count of numbers]` of each kind in a body's lines. */
export function lineRanges(c: Check): Record<EdgeKind, [number, number]> {
  const [a, b, d] = EDGE_KINDS.map((k) => c[k] * 6);
  return { open: [0, a], nonManifold: [a, b], flipped: [a + b, d] };
}

export interface CheckRow {
  label: string;
  value: number;
  /** What it means. */
  hint: string;
  /** Set for edges that can be shown on the model. */
  edges?: EdgeKind;
}

export interface CheckReport {
  shells: number;
  problems: CheckRow[];
  /** Whether there are edges to show. */
  edges: boolean;
}

/** `mesh`: whether triangles facing inwards matter. In STEP files the solid says which side is out. */
export function report(checks: Check[], mesh: boolean): CheckReport {
  const sum = (f: (c: Check) => number) => checks.reduce((s, c) => s + f(c), 0);
  const rows: CheckRow[] = [
    { label: "Open edges", value: sum((c) => c.open), hint: "Edges with a triangle on one side only: the rim of a hole or gap", edges: "open" },
    { label: "Non-manifold edges", value: sum((c) => c.nonManifold), hint: "Edges shared by more than two triangles", edges: "nonManifold" },
    { label: "Flipped edges", value: sum((c) => c.flipped), hint: "Edges between triangles that face opposite ways", edges: "flipped" },
    { label: "Inside-out bodies", value: mesh ? sum((c) => Number(c.insideOut)) : 0, hint: "Closed bodies whose triangles all face inwards" },
    { label: "Dropped triangles", value: sum((c) => c.dropped), hint: "Triangles without an area or with invalid numbers, left out when loading" },
  ];
  const problems = rows.filter((r) => r.value > 0);
  return { shells: sum((c) => c.shells), problems, edges: problems.some((r) => r.edges) };
}
