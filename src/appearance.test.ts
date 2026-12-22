import assert from "node:assert/strict";
import { test } from "node:test";
import { ORIGINAL, common, isOriginal, shownOpacity } from "./appearance.ts";

test("only a changed colour or opacity counts as changed", () => {
  assert.ok(isOriginal(ORIGINAL));
  assert.ok(!isOriginal({ color: "#ff0000", opacity: 1 }));
  assert.ok(!isOriginal({ color: null, opacity: 0.5 }));
});

test("X-ray keeps parts that are more see-through than it as they are", () => {
  assert.equal(shownOpacity(1, false), 1);
  assert.equal(shownOpacity(0.5, false), 0.5);
  assert.equal(shownOpacity(1, true), 0.22);
  assert.equal(shownOpacity(0.1, true), 0.1);
});

test("common gives what bodies share, and null where they differ", () => {
  const red = { color: "#ff0000", opacity: 0.5 };
  assert.deepEqual(common([red, { ...red }]), red);
  assert.deepEqual(common([red, { color: "#00ff00", opacity: 0.5 }]), { color: null, opacity: 0.5 });
  assert.deepEqual(common([red, ORIGINAL]), { color: null, opacity: null });
  assert.deepEqual(common([]), { color: null, opacity: null });
});
