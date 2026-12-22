import assert from "node:assert/strict";
import { test } from "node:test";
import { meshName, meshNote, meshSummary } from "./export-mesh.ts";

test("suggests the model's name with the format's extension", () => {
  assert.equal(meshName("bracket.step", "stl"), "bracket.stl");
  assert.equal(meshName("rev.2 plate.STL", "glb"), "rev.2 plate.glb");
  assert.equal(meshName(".step", "obj"), "model.obj");
});

test("says which units the file will be in", () => {
  assert.match(meshNote("stl", false, "in"), /binary.*In millimetres/);
  assert.match(meshNote("stl", true, "mm"), /text.*In millimetres/);
  assert.match(meshNote("obj", true, null), /no units/);
  assert.match(meshNote("glb", false, "mm"), /In metres\./);
  assert.match(meshNote("glb", false, null), /read as mm/);
});

test("reports what was written and what is missing", () => {
  const e = { path: "/a/b.stl", parts: 1, triangles: 1234, missing: 0 };
  assert.equal(meshSummary(e), "Saved /a/b.stl (1 part, 1,234 triangles).");
  assert.match(meshSummary({ ...e, parts: 3, missing: 2 }), /3 parts.*2 bodies could not be tessellated and are not in it/);
});
