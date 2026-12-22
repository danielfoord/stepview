import assert from "node:assert/strict";
import { test } from "node:test";
import { type Product, sections } from "./metadata.ts";

const product = (p: Partial<Product>): Product => ({ id: null, name: null, description: null, revision: null, properties: [], ...p });

test("a name that is repeated as number and description is shown once", () => {
  assert.deepEqual(sections("bolt", product({ id: "bolt", name: "bolt", description: "bolt" }), null, true), []);
  assert.deepEqual(sections("bolt", product({ id: "B-7", name: "bolt", description: "B-7", revision: "2" }), null, true), [
    { title: "Product", rows: [["Part number", "B-7"], ["Revision", "2"]] },
  ]);
});

test("a body of a part names the part", () => {
  assert.deepEqual(sections("rod", product({ name: "Housing" }), { layers: ["1", "10"], properties: [] }, false), [
    { title: "Product", rows: [["Part", "Housing"], ["Layer", "1, 10"]] },
  ]);
});

test("properties are grouped, those of the body first", () => {
  const p = product({ properties: [{ kind: "user", name: "Finish", value: "raw" }, { kind: "material", name: "Material", value: "Steel" }] });
  const b = { layers: [], properties: [{ kind: "user" as const, name: "Wall", value: "2 mm" }] };
  assert.deepEqual(sections("x", p, b, true), [
    { title: "Material", rows: [["Material", "Steel"]] },
    { title: "Properties", rows: [["Wall", "2 mm"], ["Finish", "raw"]] },
  ]);
  assert.deepEqual(sections("x", null, null, true), []);
});

test("what the CAD system measured is that of the body, and never of the whole part for one body of several", () => {
  const volume = (value: string) => ({ kind: "validation" as const, name: "Volume", value });
  const p = product({ properties: [volume("100 mm³")] });
  const listed = (body: string | null, whole: boolean) =>
    sections("x", p, body ? { layers: [], properties: [volume(body)] } : null, whole).flatMap((s) => s.rows.map((r) => r[1]));
  assert.deepEqual(listed(null, true), ["100 mm³"]);
  assert.deepEqual(listed("100.2 mm³", true), ["100.2 mm³"]);
  assert.deepEqual(listed("40 mm³", false), ["40 mm³"]);
  assert.deepEqual(listed(null, false), []);
});
