import assert from "node:assert/strict";
import { test } from "node:test";
import { innermost, named, pattern, pieces, search } from "./tree-search.ts";

interface N { name: string; parent: N | null; children: N[] }
const node = (name: string, ...children: N[]): N => {
  const n: N = { name, parent: null, children };
  children.forEach((c) => (c.parent = n));
  return n;
};
const names = (ns: Iterable<N>) => [...ns].map((n) => n.name);

const root = node("bolted.step",
  node("nut-bolt-assembly", node("Bolt M6"), node("nut")),
  node("plate"),
  node("rod-assembly", node("rod"), node("")));

test("finds names in any case and keeps the ancestors", () => {
  const f = search(root, pattern("  m6 ")!);
  assert.deepEqual(names(f.matches), ["Bolt M6"]);
  assert.deepEqual(names(f.shown).sort(), ["Bolt M6", "bolted.step", "nut-bolt-assembly"]);
  assert.deepEqual(names(f.open).sort(), ["bolted.step", "nut-bolt-assembly"]);
});

test("a matching assembly keeps its contents, closed", () => {
  const f = search(root, pattern("rod-")!);
  assert.deepEqual(names(f.matches), ["rod-assembly"]);
  assert.deepEqual(names(f.shown).sort(), ["", "bolted.step", "rod", "rod-assembly"]);
  assert.deepEqual(names(f.open), ["bolted.step"]);
  assert.deepEqual(names(innermost(f)), ["rod-assembly"]);
});

test("selecting all takes the innermost matches", () => {
  const f = search(root, pattern("bolt")!);
  assert.deepEqual(names(f.matches), ["bolted.step", "nut-bolt-assembly", "Bolt M6"]);
  assert.deepEqual(names(innermost(f)), ["Bolt M6"]);
});

test("special characters are plain text, blank is no search", () => {
  assert.equal(pattern("   "), null);
  assert.equal(search(root, pattern(".*")!).matches.length, 0);
  assert.equal(search(root, pattern(".step")!).matches.length, 1);
  for (const c of "\\^$.*+?()[]{}|/-#&~") assert.deepEqual(pieces(`a${c}b`, pattern(c)!)[1], { text: c, hit: true });
});

test("unnamed parts are found by their label", () => {
  assert.equal(search(root, pattern("unnamed")!).matches.length, 1);
});

test("splits a label around every hit", () => {
  assert.deepEqual(pieces("Bolt-bolt x", pattern("BOLT")!), [
    { text: "Bolt", hit: true }, { text: "-", hit: false }, { text: "bolt", hit: true }, { text: " x", hit: false },
  ]);
  assert.equal(pieces("İx Größe", pattern("größe")!)[1].text, "Größe");
});

test("a link's names: whole ones first, then the start of longer ones", () => {
  const frame = node("frame", node("bracket black"), node("bracket clamp steel"), node("Bracket"), node("bolt A white", node("bolt A white · body 1")), node("bolts"));
  assert.deepEqual(names(named(frame, ["bracket"]).nodes), ["Bracket"]);
  assert.deepEqual(names(named(frame, ["BRACKET CLAMP"]).nodes), ["bracket clamp steel"]);
  assert.deepEqual(names(named(frame, ["bolt A white"]).nodes), ["bolt A white"]);
  assert.deepEqual(names(named(frame, ["bolt", "bracket black"]).nodes), ["bolt A white", "bracket black"]);
  assert.deepEqual(names(named(frame, ["bolt A white · body 1", "bolt"]).nodes), ["bolt A white"]);
  assert.deepEqual(named(frame, ["hook", "bolts"]).missing, ["hook"]);
});
