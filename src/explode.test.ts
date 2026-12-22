import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { directions, groupUnits, levelChoices } from "./explode.ts";

interface Node {
  name: string;
  parent: Node | null;
}
const node = (name: string, parent: Node | null = null): Node => ({ name, parent });

// root > (left > (bolt, nut), right > (bolt2, nut2), plate)
const root = node("root");
const [left, right, plate] = ["left", "right", "plate"].map((n) => node(n, root));
const [bolt, nut] = ["bolt", "nut"].map((n) => node(n, left));
const [bolt2, nut2] = ["bolt2", "nut2"].map((n) => node(n, right));
const units = [[bolt], [nut], [bolt2], [nut2], [plate]];
const same = (n: Node) => n;
const names = (groups: Node[][]) => groups.map((g) => g.map((n) => n.name).join("+"));

test("assemblies stay whole at their level", () => {
  assert.deepEqual(names(groupUnits(units, same, 1)), ["bolt+nut", "bolt2+nut2", "plate"]);
  assert.deepEqual(names(groupUnits(units, same, 0)), ["bolt", "nut", "bolt2", "nut2", "plate"]);
});

test("a level deeper than a part moves the part on its own", () => {
  assert.equal(groupUnits(units, same, 9).length, 5);
});

test("only levels that split the model differently are offered", () => {
  assert.deepEqual(levelChoices(units, same), [{ level: 1, groups: 3 }]);
  assert.deepEqual(levelChoices([[plate]], same), []);
  // One assembly around everything makes no difference.
  const outer = node("outer");
  root.parent = outer;
  assert.deepEqual(levelChoices(units, same), [{ level: 2, groups: 3 }]);
  root.parent = null;
});

test("bodies move straight out from the centre, together with their group", () => {
  const at: Record<string, THREE.Vector3> = { a: new THREE.Vector3(3, 0, 0), b: new THREE.Vector3(1, 2, 0) };
  const middle = (g: string[]) => at[g[0]] ?? null;
  const moves = directions([["a", "cavity"], ["b"], ["odd"]], middle, new THREE.Vector3(1, 0, 0));
  assert.deepEqual(moves.get("a")!.toArray(), [3, 0, 0]);
  assert.equal(moves.get("cavity"), moves.get("a"));
  assert.deepEqual(moves.get("b")!.toArray(), [0, 3, 0]);
  assert.deepEqual(moves.get("odd")!.toArray(), [0, 0, 0]);
});
