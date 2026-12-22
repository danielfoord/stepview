import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import {
  EdgeIndex,
  circle3,
  describe,
  faceOfTriangle,
  lengthFormat,
  measure,
  movePick,
  placeGeom,
  unpackGeom,
  type FaceGeom,
  type Pick,
} from "./measure-math.ts";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const near = (a: number, b: number, tol = 1e-5) => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);
const nearV = (a: THREE.Vector3, b: THREE.Vector3, tol = 1e-5) =>
  assert.ok(a.distanceTo(b) < tol, `${a.toArray()} is not ${b.toArray()}`);
const plane = (point: THREE.Vector3, normal: THREE.Vector3): Pick => ({
  on: "face",
  point,
  geom: { kind: "plane", point, normal: normal.normalize() },
});
const hole = (point: THREE.Vector3, axisPoint: THREE.Vector3, axis: THREE.Vector3, radius = 3): Pick => ({
  on: "face",
  point,
  geom: { kind: "cylinder", point: axisPoint, axis: axis.normalize(), radius },
});
const line = (point: THREE.Vector3, dir: THREE.Vector3): Pick => ({ on: "edge", point, edge: { kind: "line", dir: dir.normalize() } });

/** Segment pairs along a polyline. */
const polyline = (pts: THREE.Vector3[]) => pts.slice(1).flatMap((p, i) => [...pts[i].toArray(), ...p.toArray()]);
const arc = (r: number, from: number, to: number, n: number) =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = from + ((to - from) * i) / n;
    return v(r * Math.cos(a), r * Math.sin(a), 0);
  });

test("two corners: distance and deltas", () => {
  const m = measure({ on: "vertex", point: v(1, 2, 3) }, { on: "vertex", point: v(4, 6, 15) });
  assert.equal(m.label, "Point to point");
  assert.equal(m.distance, 13);
  assert.deepEqual(m.delta.toArray(), [3, 4, 12]);
  assert.equal(m.angle, null);
});

test("parallel faces: perpendicular gap, not the distance between clicks", () => {
  const m = measure(plane(v(0, 0, 0), v(0, 0, -1)), plane(v(30, 40, 8), v(0, 0, 1)));
  assert.equal(m.label, "Face to face");
  near(m.distance, 8);
  assert.equal(m.angle, 0);
  assert.ok(m.points > 50);
});

test("tilted faces: angle, and distance between the clicks", () => {
  const a = THREE.MathUtils.degToRad(120);
  const m = measure(plane(v(0, 0, 0), v(0, 0, 1)), plane(v(3, 4, 0), v(Math.sin(a), 0, Math.cos(a))));
  near(m.angle!, 60);
  assert.equal(m.label, "Point to point");
  assert.equal(m.distance, 5);
});

test("two parallel holes: distance between their axes", () => {
  const m = measure(hole(v(3, 0, 5), v(0, 0, 0), v(0, 0, 1)), hole(v(23, 0, -7), v(20, 0, 99), v(0, 0, -1)));
  assert.equal(m.label, "Axis to axis");
  near(m.distance, 20);
});

test("hole axis to a face it is parallel to, in either order", () => {
  const h = hole(v(3, 0, 5), v(0, 0, 0), v(0, 0, 1));
  const f = plane(v(-12, 30, 1), v(-1, 0, 0));
  for (const m of [measure(h, f), measure(f, h)]) {
    near(m.distance, 12);
    assert.equal(m.angle, 0);
  }
  assert.equal(measure(h, plane(v(0, 0, 9), v(0, 0, 1))).angle, 90);
});

test("corner to face and to edge: perpendicular distance, in either order", () => {
  const p: Pick = { on: "vertex", point: v(5, 6, 7) };
  for (const m of [measure(p, plane(v(100, 100, 0), v(0, 0, 1))), measure(plane(v(100, 100, 0), v(0, 0, 1)), p)]) near(m.distance, 7);
  near(measure(p, line(v(0, 6, 3), v(1, 0, 0))).distance, 4);
});

test("edges: angle between them", () => near(measure(line(v(0, 0, 0), v(1, 0, 0)), line(v(0, 0, 0), v(-1, 1, 0))).angle!, 45));

test("finds the face that owns a triangle, skipping empty faces", () => {
  const ranges = new Uint32Array([0, 2, 2, 0, 2, 5, 7, 1]);
  assert.deepEqual([0, 1, 2, 6, 7, 8].map((t) => faceOfTriangle(ranges, t)), [0, 0, 2, 2, 3, -1]);
  assert.equal(faceOfTriangle(new Uint32Array(), 0), -1);
});

test("unpacks and places a surface, with mirroring and scale", () => {
  const packed = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 1.5, 0, 1, 2, 3, 0, 0, 1]);
  assert.equal(unpackGeom(packed, 0), null);
  const m = new THREE.Matrix4().makeScale(-2, 2, 2).setPosition(10, 0, 0);
  const g = placeGeom(unpackGeom(packed, 1)!, m) as Extract<FaceGeom, { kind: "cylinder" }>;
  near(g.radius, 3);
  nearV(g.point, v(8, 4, 6));
  nearV(g.axis, v(0, 0, 1));
});

test("square: every end is a corner and each side is a straight edge", () => {
  const ix = new EdgeIndex(new Float32Array(polyline([v(0, 0, 0), v(2, 0, 0), v(2, 2, 0), v(0, 2, 0), v(0, 0, 0)])));
  for (let e = 0; e < 8; e++) assert.ok(ix.isCorner(e));
  assert.equal(ix.shape(0).kind, "line");
});

test("straight edge in several pieces has no corners inside it", () => {
  const ix = new EdgeIndex(new Float32Array(polyline([v(0, 0, 0), v(1, 1, 0), v(3, 3, 0)])));
  assert.deepEqual([0, 1, 2, 3].map((e) => ix.isCorner(e)), [true, false, false, true]);
  assert.equal(ix.shape(1).kind, "line");
});

test("full circle and arc give their radius and centre", () => {
  for (const pts of [arc(6, 0, 2 * Math.PI, 32), arc(6, 0.2, 1.9, 12)]) {
    const ix = new EdgeIndex(new Float32Array(polyline(pts)));
    const c = ix.shape(5);
    assert.ok(c.kind === "circle", c.kind);
    near(c.radius, 6, 1e-4);
    nearV(c.center, v(0, 0, 0), 1e-4);
  }
});

test("an ellipse is a curve, not a circle", () => {
  const pts = arc(6, 0, 2 * Math.PI, 32).map((p) => v(p.x, p.y * 0.8, 0));
  assert.equal(new EdgeIndex(new Float32Array(polyline(pts))).shape(3).kind, "curve");
});

test("collinear points have no circle", () => assert.equal(circle3(v(0, 0, 0), v(1, 1, 1), v(2, 2, 2)), null));

test("lengths hide 32-bit noise and negative zero", () => {
  const mm = lengthFormat(250, "mm");
  assert.equal(mm(6.500000476837158), "6.5 mm");
  assert.equal(mm(-0.00001), "0 mm");
  assert.equal(lengthFormat(0.08, "metre")(0.0015875), "0.0015875 m");
  assert.equal(lengthFormat(5000, null)(12.3456), "12.35");
});

test("describes a hole by diameter", () => {
  const d = describe(hole(v(3, 0, 0), v(0, 0, 0), v(0, 0, 1)), lengthFormat(50, "mm"));
  assert.equal(d.title, "Cylinder");
  assert.deepEqual(d.rows[0], ["Diameter", "6 mm"]);
});

test("a spot moves along with its part, and measures the same after moving back", () => {
  const by = v(10, -5, 2);
  const a = hole(v(3, 0, 1), v(0, 0, 0), v(0, 0, 1));
  const b = hole(v(23, 0, 4), v(20, 0, 0), v(0, 0, 1));
  const moved = movePick(b, by);
  nearV(moved.point, v(33, -5, 6));
  const back = movePick(moved, by.clone().negate());
  assert.equal(measure(a, back).label, measure(a, b).label);
  near(measure(a, back).distance, 20);
  const edge = movePick({ on: "edge", point: v(1, 0, 0), edge: { kind: "circle", center: v(0, 0, 0), axis: v(0, 0, 1), radius: 1 } }, by);
  assert.ok(edge.on === "edge" && edge.edge.kind === "circle" && edge.edge.radius === 1);
  if (edge.on === "edge" && edge.edge.kind === "circle") nearV(edge.edge.center, by);
});
