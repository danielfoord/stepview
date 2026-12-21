import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { massRows, total, type Mass } from "./mass.ts";

const body = (volume: number | null, extra: Partial<Mass> = {}): Mass => ({
  area: 6, volume, centroid: volume === null ? null : [1, 0, 0], openEdges: 0, flippedEdges: 0, exact: true, void: false, ...extra,
});
const at = (x: number) => new THREE.Matrix4().makeTranslation(x, 0, 0);
const rows = (t: ReturnType<typeof total>) => Object.fromEntries(massRows(t, "mm", (v) => v.toArray().join(", ")));

test("adds bodies, with the centroid weighted by volume", () => {
  const t = total([{ mass: body(1), matrix: at(0) }, { mass: body(3), matrix: at(8) }]);
  assert.equal(t.volume, 4);
  assert.equal(t.area, 12);
  assert.equal(t.centroid!.x, (1 * 1 + 3 * 9) / 4);
});

test("mirrored and scaled placements", () => {
  const t = total([{ mass: body(1), matrix: new THREE.Matrix4().makeScale(-2, 2, 2) }]);
  assert.ok(Math.abs(t.volume! - 8) < 1e-9 && Math.abs(t.area - 24) < 1e-9);
  assert.ok(Math.abs(t.centroid!.x + 2) < 1e-9);
});

test("a cavity is already off its solid, but counts by itself", () => {
  const solid = { mass: body(8), matrix: at(0) };
  const hole = { mass: body(2, { void: true, centroid: [4, 0, 0] }), matrix: at(0) };
  assert.deepEqual(total([solid, hole]), total([solid]));
  assert.equal(total([hole]).volume, 2);
});

test("open bodies are left out of the volume, and said to be", () => {
  const open = { mass: body(null, { openEdges: 4 }), matrix: at(0) };
  const t = total([{ mass: body(5), matrix: at(0) }, open]);
  assert.equal(t.volume, 5);
  assert.equal(t.centroid, null);
  assert.equal(rows(t)["Not in volume"], "1 open part (4 open edges)");
  assert.equal(rows(total([open])).Volume, "open mesh");
  assert.equal(rows(total([open]))["Not closed"], "1 open part (4 open edges)");
});

test("marks values from approximated curves", () => {
  const t = total([{ mass: body(1234.5678), matrix: at(0) }]);
  assert.equal(rows(t).Volume, "1,234.6 mm³");
  const round = total([{ mass: body(1234.5678, { exact: false }), matrix: at(0) }]);
  assert.equal(rows(round).Volume, "≈ 1,234.6 mm³");
  assert.equal(rows(t)["Surface area"], "6 mm²");
});
