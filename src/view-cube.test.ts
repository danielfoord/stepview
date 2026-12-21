import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { cubeRegion } from "./view-cube.ts";

/** Orientation of a Z-up camera looking at the origin from `dir`. */
function from(x: number, y: number, z: number) {
  const m = new THREE.Matrix4().lookAt(new THREE.Vector3(x, y, z), new THREE.Vector3(), new THREE.Vector3(0, 0, 1));
  return new THREE.Quaternion().setFromRotationMatrix(m);
}
const at = (x: number, y: number, q: THREE.Quaternion) => cubeRegion(x, y, q)?.toArray().map((c) => c + 0) ?? null;

test("from the front: middle, sides and corners of the front face", () => {
  const q = from(0, -1, 0);
  assert.deepEqual(at(0, 0, q), [0, -1, 0]);
  assert.deepEqual(at(0.35, 0, q), [1, -1, 0]);
  assert.deepEqual(at(0, 0.35, q), [0, -1, 1]);
  assert.deepEqual(at(-0.35, -0.35, q), [-1, -1, -1]);
});

test("from the top: Y is up on screen", () => {
  const q = from(0, -1e-4, 1);
  assert.deepEqual(at(0, 0, q), [0, 0, 1]);
  assert.deepEqual(at(0, 0.35, q), [0, 1, 1]);
});

test("from an isometric view the middle is the nearest corner", () => {
  assert.deepEqual(at(0, 0, from(1, -1, 1)), [1, -1, 1]);
});

test("beside the cube there is nothing", () => assert.equal(at(0.95, 0.95, from(0, -1, 0)), null));

test("every one of the 26 regions can be reached", () => {
  const seen = new Set<string>();
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
    const q = from(x, y, z);
    for (let i = -20; i <= 20; i++) for (let j = -20; j <= 20; j++) {
      const r = at(i / 20, j / 20, q);
      if (r) seen.add(r.join());
    }
  }
  assert.equal(seen.size, 26);
});
