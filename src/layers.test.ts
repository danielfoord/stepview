import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { test } from "node:test";

const here = import.meta.dirname;
const files = readdirSync(here, { recursive: true }).map((f) => normalize(String(f))).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
const isUi = (f: string) => dirname(f) === "ui";
/** What each file takes from the others. Types don't count: they are gone when it runs. */
const takes = new Map(files.map((f) => {
  const text = readFileSync(join(here, f), "utf8");
  const from = [...text.matchAll(/^import (?!type )(?:[^;]*? from )?"(\.[^"]+)";/gm)].map((m) => normalize(join(dirname(f), m[1])) + ".ts");
  return [f, from.filter((g) => existsSync(join(here, g)))];
}));

test("no two files need each other", () => {
  const done = new Set<string>();
  const follow = (f: string, way: string[]) => {
    assert.ok(!way.includes(f), [...way.slice(way.indexOf(f)), f].join(" needs "));
    if (done.has(f)) return;
    for (const other of takes.get(f)!) follow(other, [...way, f]);
    done.add(f);
  };
  files.forEach((f) => follow(f, []));
});

test("only ui/ and main.ts know what is on the page", () => {
  assert.ok(files.filter(isUi).length > 20);
  for (const f of files) if (!isUi(f) && f !== "main.ts") assert.deepEqual(takes.get(f)!.filter(isUi), [], f);
});

test("everything in ui/ is started", () => {
  const started = new Set<string>();
  const start = (f: string) => {
    for (const other of takes.get(f)!) if (!started.has(other)) start((started.add(other), other));
  };
  start("main.ts");
  assert.deepEqual(files.filter((f) => isUi(f) && !started.has(f)), []);
});

test("the parts of the viewer don't know the viewer", () => {
  const parts = files.filter((f) => dirname(f) === "viewer");
  assert.ok(parts.length > 5);
  for (const f of parts) assert.ok(!takes.get(f)!.includes("viewer.ts"), f);
});
