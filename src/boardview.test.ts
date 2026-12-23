import assert from "node:assert/strict";
import { test } from "node:test";
import { referencesOf } from "./boardview.ts";

interface Part {
  occurrence?: string;
  parent: Part | null;
}

const board: Part = { parent: null };
const j1: Part = { occurrence: "J1", parent: board };
const shell: Part = { parent: j1 };
const u3: Part = { occurrence: "U3", parent: board };

test("a part goes by its reference on the board, and so does what is inside it", () => {
  assert.deepEqual(referencesOf([j1]), ["J1"]);
  assert.deepEqual(referencesOf([shell]), ["J1"]);
  assert.deepEqual(referencesOf([shell, u3, j1]), ["J1", "U3"]);
});

test("the board itself has none", () => {
  assert.deepEqual(referencesOf([board, { parent: board }]), []);
  assert.deepEqual(referencesOf([]), []);
});
