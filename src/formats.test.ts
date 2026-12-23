import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { dialogFilters, formatOf, isMesh, lacksUnits } from "./formats.ts";

test("formats go by the extension, in any case", () => {
  assert.deepEqual(["/a/b.STP", "b.step", "x.y.stl", "C:\\d\\e.Obj", "part.3MF"].map(formatOf), ["step", "step", "stl", "obj", "3mf"]);
  assert.deepEqual(["a.stl.txt", "stl", "/x.stl/readme", ""].map(formatOf), [null, null, null, null]);
});

test("meshes, and which of them have no units", () => {
  assert.deepEqual((["step", "stl", "obj", "3mf", undefined] as const).map(isMesh), [false, true, true, true, false]);
  assert.deepEqual((["step", "stl", "obj", "3mf", undefined] as const).map(lacksUnits), [false, true, true, false, false]);
});

test("the dialog, the app and the system agree on the extensions", () => {
  const all = dialogFilters()[0].extensions;
  const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  assert.deepEqual([...all].sort(), conf.bundle.fileAssociations.flatMap((a: { ext: string[] }) => a.ext).sort());
  const rust = readFileSync("src-tauri/loader/src/lib.rs", "utf8").match(/fn is_model[^}]*Some\(([^)]*)\)/)![1];
  assert.deepEqual([...rust.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort(), [...new Set(all.map((e) => e.toLowerCase()))].sort());
});
