import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { axisPlane, bodyUnits, entry, facePlane, isInside, nextPlane, placePlane, solids, winding, type SectionPlane } from "./section.ts";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const box = new THREE.Box3(V(0, 0, 0), V(10, 20, 40));
const cut = (p: SectionPlane, at: THREE.Vector3) => placePlane(p, box).distanceToPoint(at) < 0;

function block(size: number, at: THREE.Vector3, inwards = false) {
  const g = new THREE.BoxGeometry(size, size, size).translate(at.x, at.y, at.z);
  const index = g.getIndex()!;
  if (inwards) for (let i = 0; i < index.count; i += 3) {
    const b = index.getX(i + 1);
    index.setX(i + 1, index.getX(i + 2));
    index.setX(i + 2, b);
  }
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  return { mesh, winding: winding(g.getAttribute("position").array, index.array)! };
}

test("an axis plane cuts away the far side, or the near side when flipped", () => {
  const y = { ...axisPlane("y"), pos: 0.25 }; // at y = 5
  assert.ok(cut(y, V(0, 6, 0)) && !cut(y, V(0, 4, 0)));
  const f = { ...y, flip: true };
  assert.ok(!cut(f, V(0, 6, 0)) && cut(f, V(0, 4, 0)));
});

test("a plane at the end of its range cuts nothing", () => {
  assert.ok(!cut({ ...axisPlane("z"), pos: 1 }, V(0, 0, 40)));
  assert.ok(!cut({ ...axisPlane("z"), pos: 0, flip: true }, V(0, 0, 0)));
});

test("a plane on a face inside the model cuts that face away", () => {
  for (const flip of [false, true]) assert.ok(cut({ ...axisPlane("x"), flip }, V(5, 1, 1)));
});

test("a plane from a face goes through the face and cuts what is in front", () => {
  const n = V(1, 1, 0).normalize();
  const p = facePlane(V(4, 6, 3), n.clone().multiplyScalar(3), box);
  assert.equal(p.axis, null);
  assert.ok(Math.abs(placePlane(p, box).distanceToPoint(V(4, 6, 3))) < 0.01);
  assert.ok(cut(p, V(4, 6, 3).add(n)) && !cut(p, V(4, 6, 3).sub(n)));
});

test("added planes take the axes in turn", () => {
  const planes = [axisPlane("y")];
  planes.push(nextPlane(planes));
  planes.push(nextPlane(planes));
  assert.deepEqual(planes.map((p) => p.axis), ["y", "x", "z"]);
});

test("a ray enters through the last plane it crosses", () => {
  const ray = new THREE.Ray(V(50, 4, 50), V(-1, 0, -1).normalize());
  const x = placePlane(axisPlane("x"), box); // at x = 5
  const z = placePlane(axisPlane("z"), box); // at z = 20
  const e = entry(ray, [x, z, placePlane({ ...axisPlane("x"), flip: true }, box)])!;
  assert.equal(e.plane, x);
  assert.ok(Math.abs(ray.at(e.distance, V(0, 0, 0)).x - 5) < 0.01);
  assert.equal(entry(new THREE.Ray(V(50, 4, 50), V(1, 0, 0)), [x]), null);
});

test("winding tells which way a mesh faces", () => {
  assert.equal(block(2, V(100, 100, 100)).winding, 1);
  assert.equal(block(2, V(100, 100, 100), true).winding, -1);
});

test("an open mesh has no inside, but one with a hairline gap does", () => {
  const g = new THREE.BoxGeometry(3, 4, 5);
  const [p, i] = [g.getAttribute("position").array.slice(), [...g.getIndex()!.array]];
  assert.equal(winding(p, i.slice(6)), null); // a side missing
  assert.equal(winding(p, i.slice(12)), null); // a tube: two opposite sides missing
  assert.equal(winding(p, i.slice(0, 6)), null); // a sheet
  p[0] += 0.004; // one corner of one side
  assert.equal(winding(p, i), 1);
});

test("a solid is filled except in its cavity, whichever way the meshes face", () => {
  const ray = new THREE.Raycaster(V(0.3, 0.2, 50), V(0, 0, -1));
  for (const a of [false, true]) for (const b of [false, true]) {
    const outer = block(10, V(0, 0, 0), a);
    const cavity = block(4, V(0, 0, 0), b);
    const other = block(30, V(0, 0, 0));
    const [big, solid] = solids([{ ...other, void: false }, { ...cavity, void: true }, { ...outer, void: false }]);
    assert.deepEqual([big.length, solid.length], [1, 2]);
    const inside = (z: number) => isInside(ray, 50 - z, solid);
    assert.deepEqual([6, 4, 0, -4, -6].map(inside), [false, true, false, true, false]);
  }
});

test("a mirrored body is filled too", () => {
  const { mesh, winding: w } = block(10, V(0, 0, 0));
  mesh.matrixWorld.makeScale(-1, 1, 1);
  assert.ok(isInside(new THREE.Raycaster(V(0.3, 0.2, 50), V(0, 0, -1)), 50, [{ mesh, sign: w }]));
});

test("a cavity goes with its solid, and every other body is on its own", () => {
  const outer = block(10, V(0, 0, 0));
  const hole = block(4, V(0, 0, 0), true);
  const other = block(2, V(50, 0, 0));
  const stray = block(2, V(90, 0, 0), true);
  const bodies = [outer, hole, other, stray].map((b, i) => ({ mesh: b.mesh, void: i === 1 || i === 3 }));
  assert.deepEqual(
    bodyUnits(bodies).map((u) => u.map((m) => bodies.findIndex((b) => b.mesh === m))),
    [[0, 1], [2], [3]],
  );
});
