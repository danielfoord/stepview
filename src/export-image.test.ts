import assert from "node:assert/strict";
import { test } from "node:test";
import { imageName, packImage } from "./export-image.ts";

test("suggests the model's name as a PNG", () => {
  assert.equal(imageName("bracket.step"), "bracket.png");
  assert.equal(imageName("rev.2 plate.STL"), "rev.2 plate.png");
  assert.equal(imageName("noext"), "noext.png");
  assert.equal(imageName(".step"), "view.png");
});

test("packs the name's length in bytes, the name and the image", () => {
  const b = packImage("é.png", new Uint8Array([1, 2, 3]));
  assert.deepEqual([...b.subarray(0, 4)], [6, 0, 0, 0]);
  assert.equal(new TextDecoder().decode(b.subarray(4, 10)), "é.png");
  assert.deepEqual([...b.subarray(10)], [1, 2, 3]);
});
