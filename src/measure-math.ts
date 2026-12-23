// The geometry behind the measure tool: no DOM and no rendering, so it can be
// unit tested (measure-math.test.ts).

import * as THREE from "three";

type V = THREE.Vector3;

/** The analytic surface of a face. Mirrors `src-tauri/loader/src/step/surface.rs`. */
export type FaceGeom =
  | { kind: "plane"; point: V; normal: V }
  | { kind: "cylinder"; point: V; axis: V; radius: number }
  | { kind: "cone"; apex: V; axis: V; halfAngle: number }
  | { kind: "sphere"; center: V; radius: number }
  | { kind: "torus"; center: V; axis: V; major: number; minor: number };

export type EdgeGeom =
  | { kind: "line"; dir: V }
  | { kind: "circle"; center: V; axis: V; radius: number }
  | { kind: "curve" };

/** Something the user clicked, in world space. */
export type Pick =
  | { on: "vertex"; point: V }
  | { on: "edge"; point: V; edge: EdgeGeom }
  /** `geom` is null for free-form faces. */
  | { on: "face"; point: V; geom: FaceGeom | null; cut?: boolean };

export interface Measurement {
  /** What `distance` is measured between. */
  label: string;
  distance: number;
  from: V;
  to: V;
  /** Between the two clicked points. */
  points: number;
  delta: V;
  /** Degrees, 0 to 90; null when either pick has no direction. */
  angle: number | null;
}

/** Directions within this angle (degrees) count as parallel. */
const PARALLEL = 0.02;
/** An edge that turns more than this (degrees) has a corner there. */
const CORNER = 30;

const deg = THREE.MathUtils.radToDeg;

// ------------------------------------------------------------------- faces

const GEOM_FLOATS = 9;

/** Reads face `i` of the packed surfaces; null if it has no analytic form. */
export function unpackGeom(data: Float32Array, i: number): FaceGeom | null {
  const [kind, a, b, x, y, z, dx, dy, dz] = data.subarray(i * GEOM_FLOATS, (i + 1) * GEOM_FLOATS);
  const p = new THREE.Vector3(x, y, z);
  const d = new THREE.Vector3(dx, dy, dz);
  switch (kind) {
    case 1:
      return { kind: "plane", point: p, normal: d };
    case 2:
      return { kind: "cylinder", point: p, axis: d, radius: a };
    case 3:
      return { kind: "cone", apex: p, axis: d, halfAngle: a };
    case 4:
      return { kind: "sphere", center: p, radius: a };
    case 5:
      return { kind: "torus", center: p, axis: d, major: a, minor: b };
    default:
      return null;
  }
}

/** Moves a surface by an instance placement (rigid, possibly mirrored or scaled). */
export function placeGeom(g: FaceGeom, m: THREE.Matrix4): FaceGeom {
  const p = (v: V) => v.clone().applyMatrix4(m);
  const d = (v: V) => v.clone().transformDirection(m);
  const s = Math.cbrt(Math.abs(m.determinant()));
  switch (g.kind) {
    case "plane":
      return { kind: g.kind, point: p(g.point), normal: d(g.normal) };
    case "cylinder":
      return { kind: g.kind, point: p(g.point), axis: d(g.axis), radius: g.radius * s };
    case "cone":
      return { kind: g.kind, apex: p(g.apex), axis: d(g.axis), halfAngle: g.halfAngle };
    case "sphere":
      return { kind: g.kind, center: p(g.center), radius: g.radius * s };
    case "torus":
      return { kind: g.kind, center: p(g.center), axis: d(g.axis), major: g.major * s, minor: g.minor * s };
  }
}

/** The face that owns a triangle, from `[first, count]` pairs in order; -1 if none. */
export function faceOfTriangle(ranges: Uint32Array, tri: number): number {
  let lo = 0;
  let hi = ranges.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const first = ranges[mid * 2];
    if (tri < first) hi = mid - 1;
    else if (tri >= first + ranges[mid * 2 + 1]) lo = mid + 1;
    else return mid;
  }
  return -1;
}

// ------------------------------------------------------------------- edges

/** The circle through three points; null if they are nearly collinear. */
export function circle3(a: V, b: V, c: V): { center: V; axis: V; radius: number } | null {
  const ab = b.clone().sub(a);
  const ac = c.clone().sub(a);
  const n = ab.clone().cross(ac);
  const n2 = n.lengthSq();
  const scale = Math.max(ab.lengthSq(), ac.lengthSq());
  if (!(n2 > 1e-10 * scale * scale)) return null;
  const off = n
    .clone()
    .cross(ab)
    .multiplyScalar(ac.lengthSq())
    .add(ac.clone().cross(n).multiplyScalar(ab.lengthSq()))
    .divideScalar(2 * n2);
  return { center: a.clone().add(off), axis: n.normalize(), radius: off.length() };
}

/**
 * How a body's edge segments join up. Edges arrive as loose segment pairs;
 * this finds the corners to snap to and the whole edge a segment is part of.
 */
export class EdgeIndex {
  readonly seg: Float32Array;
  readonly count: number;
  /** Segment end -> joint; ends at the same place share one. */
  private joint: Uint32Array;
  /** Joint -> its segment ends. */
  private ends: number[][] = [];
  private corner: boolean[];

  constructor(seg: Float32Array) {
    this.seg = seg;
    this.count = Math.floor(seg.length / 6);
    this.joint = new Uint32Array(this.count * 2);
    let max = 0;
    for (const v of seg) max = Math.max(max, Math.abs(v));
    const q = max * 2e-6 || 1;
    const ids = new Map<string, number>();
    for (let e = 0; e < this.count * 2; e++) {
      const key = `${Math.round(seg[e * 3] / q)},${Math.round(seg[e * 3 + 1] / q)},${Math.round(seg[e * 3 + 2] / q)}`;
      let id = ids.get(key);
      if (id === undefined) {
        id = this.ends.length;
        ids.set(key, id);
        this.ends.push([]);
      }
      this.joint[e] = id;
      this.ends[id].push(e);
    }
    this.corner = this.ends.map((ends) => {
      if (ends.length !== 2) return true;
      // Straight on means the two directions away from the joint are opposite.
      return 180 - deg(this.away(ends[0]).angleTo(this.away(ends[1]))) > CORNER;
    });
  }

  /** End `e` (segment `e >> 1`) in the body's coordinates. */
  end(e: number, out = new THREE.Vector3()): V {
    return out.fromArray(this.seg, e * 3);
  }

  /** Whether an edge ends or turns sharply here. */
  isCorner(e: number): boolean {
    return this.corner[this.joint[e]];
  }

  private away(e: number): V {
    return this.end(e ^ 1).sub(this.end(e));
  }

  /** The points of the whole edge that segment `s` belongs to, up to its corners. */
  chain(s: number): V[] {
    const walk = (from: number): { pts: V[]; closed: boolean } => {
      const pts = [this.end(from)];
      let e = from;
      while (!this.isCorner(e)) {
        const [a, b] = this.ends[this.joint[e]];
        e = (a === e ? b : a) ^ 1;
        if (e >> 1 === s) return { pts, closed: true };
        pts.push(this.end(e));
      }
      return { pts, closed: false };
    };
    const fwd = walk(s * 2 + 1);
    if (fwd.closed) return fwd.pts;
    return [...walk(s * 2).pts.reverse(), ...fwd.pts];
  }

  /** The shape of the edge that segment `s` belongs to. */
  shape(s: number): EdgeGeom {
    const pts = this.chain(s);
    const n = pts.length;
    const dir = pts[n - 1].clone().sub(pts[0]);
    const len = dir.length();
    if (n === 2) return { kind: "line", dir: dir.normalize() };
    if (len > 0) {
      dir.divideScalar(len);
      const off = Math.max(...pts.map((p) => p.clone().sub(pts[0]).cross(dir).length()));
      if (off < len * 1e-5) return { kind: "line", dir };
    }
    const c = circle3(pts[0], pts[Math.floor(n / 3)], pts[Math.floor((2 * n) / 3)]);
    // Three points always fit a circle, so ask for more that agree.
    if (c && n > 3 && pts.every((p) => onCircle(p, c))) return { kind: "circle", ...c };
    return { kind: "curve" };
  }
}

function onCircle(p: V, c: { center: V; axis: V; radius: number }) {
  const d = p.clone().sub(c.center);
  const tol = c.radius * 1e-3;
  return Math.abs(d.length() - c.radius) < tol && Math.abs(d.dot(c.axis)) < tol;
}

export function placeEdge(g: EdgeGeom, m: THREE.Matrix4): EdgeGeom {
  if (g.kind === "line") return { kind: g.kind, dir: g.dir.clone().transformDirection(m) };
  if (g.kind === "curve") return g;
  return {
    kind: g.kind,
    center: g.center.clone().applyMatrix4(m),
    axis: g.axis.clone().transformDirection(m),
    radius: g.radius * Math.cbrt(Math.abs(m.determinant())),
  };
}

/** The same spot on a part that has moved. */
export function movePick(k: Pick, by: V): Pick {
  const m = new THREE.Matrix4().makeTranslation(by);
  const point = k.point.clone().add(by);
  if (k.on === "vertex") return { ...k, point };
  if (k.on === "edge") return { ...k, point, edge: placeEdge(k.edge, m) };
  return { ...k, point, geom: k.geom && placeGeom(k.geom, m) };
}

// ------------------------------------------------------------ measurements

/** What a pick stands for when measuring from it. */
type Shape = { type: "point" | "line" | "plane"; name: string; p: V; d: V | null };

function shapeOf(k: Pick): Shape {
  const at = (name: string, p = k.point): Shape => ({ type: "point", name, p, d: null });
  if (k.on === "vertex") return at("point");
  if (k.on === "edge") {
    if (k.edge.kind === "line") return { type: "line", name: "edge", p: k.point, d: k.edge.dir };
    if (k.edge.kind === "circle") return { type: "line", name: "axis", p: k.edge.center, d: k.edge.axis };
    return at("point");
  }
  switch (k.geom?.kind) {
    case "plane":
      return { type: "plane", name: "face", p: k.point, d: k.geom.normal };
    case "cylinder":
      return { type: "line", name: "axis", p: k.geom.point, d: k.geom.axis };
    case "cone":
      return { type: "line", name: "axis", p: k.geom.apex, d: k.geom.axis };
    case "torus":
      return { type: "line", name: "axis", p: k.geom.center, d: k.geom.axis };
    case "sphere":
      return at("centre", k.geom.center);
    default:
      return at("point");
  }
}

/** The closest point to `p` on a shape. */
function closest(s: Shape, p: V): V {
  if (!s.d) return s.p.clone();
  const t = p.clone().sub(s.p).dot(s.d);
  return s.type === "plane" ? p.clone().addScaledVector(s.d, -t) : s.p.clone().addScaledVector(s.d, t);
}

/**
 * Measures between two picks. Faces, edges and axes that are parallel (or a
 * point and any of them) give their perpendicular distance; anything else
 * gives the distance between the clicked points.
 */
export function measure(a: Pick, b: Pick): Measurement {
  const delta = b.point.clone().sub(a.point);
  const A = shapeOf(a);
  const B = shapeOf(b);

  let angle: number | null = null;
  let parallel = true;
  if (A.d && B.d) {
    const dirs = deg(Math.acos(Math.min(1, Math.abs(A.d.dot(B.d)))));
    // A plane's direction is its normal, so against a line it is 90° off.
    angle = A.type === B.type ? dirs : 90 - dirs;
    parallel = angle < PARALLEL;
    if (parallel) angle = 0;
  }

  let from = a.point.clone();
  let to = b.point.clone();
  let label = "Point to point";
  if (parallel && !(A.name === "point" && B.name === "point")) {
    label = `${cap(A.name)} to ${B.name}`;
    // Drop the perpendicular onto the plane, if there is one, from a point on
    // the other shape near where A was clicked.
    const start = A.type === "point" ? A.p : a.point;
    if (B.type === "plane") {
      from = closest(A, start);
      to = closest(B, from);
    } else {
      to = closest(B, start);
      from = closest(A, to);
    }
  }
  return { label, distance: from.distanceTo(to), from, to, points: delta.length(), delta, angle };
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

// -------------------------------------------------------------- formatting

/**
 * Formats lengths without showing 32-bit rounding noise: about 7 significant
 * digits of the largest coordinate are real.
 */
export function lengthFormat(maxCoord: number, units: string | null): (v: number) => string {
  const digits = Math.min(8, Math.max(0, 6 - Math.ceil(Math.log10(Math.max(maxCoord, 1e-9)))));
  const f = new Intl.NumberFormat("en-US", { maximumFractionDigits: digits });
  const unit = units === "metre" ? "m" : units;
  return (v) => {
    const s = f.format(v);
    return (s === "-0" ? "0" : s) + (unit ? ` ${unit}` : "");
  };
}

export const formatAngle = (v: number) =>
  `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(v)}°`;

export type Row = [string, string | null];

/** What is known about a single pick. */
export function describe(k: Pick, len: (v: number) => string): { title: string; rows: Row[] } {
  const xyz = (v: V) => [v.x, v.y, v.z].map((c) => len(c).replace(/ .*/, "")).join(", ");
  const dir = (v: V) => [v.x, v.y, v.z].map((c) => String(Number(c.toFixed(3)) || 0)).join(", ");
  const round = (r: number): Row[] => [
    ["Diameter", len(2 * r)],
    ["Radius", len(r)],
  ];
  const point: Row = ["Point", xyz(k.point)];
  if (k.on === "vertex") return { title: "Vertex", rows: [point] };
  if (k.on === "edge") {
    const e = k.edge;
    if (e.kind === "line") return { title: "Straight edge", rows: [point, ["Direction", dir(e.dir)]] };
    if (e.kind === "circle")
      return { title: "Circular edge", rows: [...round(e.radius), ["Centre", xyz(e.center)], ["Axis", dir(e.axis)], point] };
    return { title: "Curved edge", rows: [point] };
  }
  const g = k.geom;
  switch (g?.kind) {
    case "plane":
      return { title: "Flat face", rows: [point, ["Normal", dir(g.normal)]] };
    case "cylinder":
      return { title: "Cylinder", rows: [...round(g.radius), ["Axis", dir(g.axis)], point] };
    case "cone":
      return { title: "Cone", rows: [["Cone angle", formatAngle(2 * deg(g.halfAngle))], ["Axis", dir(g.axis)], point] };
    case "sphere":
      return { title: "Sphere", rows: [...round(g.radius), ["Centre", xyz(g.center)], point] };
    case "torus":
      return {
        title: "Torus",
        rows: [["Tube radius", len(g.minor)], ["Ring radius", len(g.major)], ["Centre", xyz(g.center)], ["Axis", dir(g.axis)], point],
      };
    default:
      return { title: "Free-form face", rows: [point] };
  }
}
