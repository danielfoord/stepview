import assert from "node:assert/strict";
import { test } from "node:test";
import { matchTrees } from "./tree-match.ts";

interface N { name: string; id: string; children: N[] }
const n = (name: string, id: string, ...children: N[]): N => ({ name, id, children });
const ids = (a: N, b: N) => Object.fromEntries([...matchTrees(a, b)].map(([x, y]) => [x.id, y.id]));

test("pairs nodes by path, whatever their order", () => {
  const a = n("v1.step", "r", n("left", "l", n("bolt", "lb")), n("right", "r1", n("bolt", "rb")));
  const b = n("v2.step", "R", n("right", "R1", n("bolt", "RB")), n("new", "N"), n("left", "L", n("bolt", "LB")));
  assert.deepEqual(ids(a, b), { r: "R", l: "L", lb: "LB", r1: "R1", rb: "RB" });
});

test("pairs nodes of the same name in order", () => {
  const a = n("m", "r", n("bolt", "1"), n("nut", "2"), n("bolt", "3"), n("bolt", "4"));
  const b = n("m", "R", n("bolt", "A"), n("bolt", "B"), n("nut", "C"));
  assert.deepEqual(ids(a, b), { r: "R", 1: "A", 2: "C", 3: "B" });
});

test("a renamed part has no counterpart, nor does anything inside it", () => {
  assert.deepEqual(ids(n("m", "r", n("a", "1", n("x", "2"))), n("m", "R", n("b", "A", n("x", "B")))), { r: "R" });
});
