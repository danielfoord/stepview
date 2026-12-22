import assert from "node:assert/strict";
import { test } from "node:test";
import { type Check, lineRanges, report } from "./mesh-check.ts";

const good: Check = { shells: 1, open: 0, nonManifold: 0, flipped: 0, insideOut: false, dropped: 0 };

test("good meshes have no problems", () => {
  assert.deepEqual(report([good, { ...good, shells: 2 }], true), { shells: 3, problems: [], edges: false });
});

test("adds up what is wrong and leaves out the rest", () => {
  const r = report([{ ...good, open: 4 }, { ...good, open: 3, flipped: 1 }], true);
  assert.deepEqual(r.problems.map((p) => [p.label, p.value, p.edges]), [
    ["Open edges", 7, "open"],
    ["Flipped edges", 1, "flipped"],
  ]);
  assert.ok(r.edges);
});

test("dropped triangles and inside-out bodies have no edges to show", () => {
  const r = report([{ ...good, dropped: 2, insideOut: true }], true);
  assert.deepEqual(r.problems.map((p) => p.value), [1, 2]);
  assert.ok(!r.edges);
});

test("STEP cavities facing inwards are fine", () => {
  assert.deepEqual(report([{ ...good, insideOut: true }], false).problems, []);
});

test("finds each kind of edge in the lines", () => {
  assert.deepEqual(lineRanges({ ...good, open: 2, nonManifold: 1, flipped: 3 }), {
    open: [0, 12],
    nonManifold: [12, 6],
    flipped: [18, 18],
  });
});
