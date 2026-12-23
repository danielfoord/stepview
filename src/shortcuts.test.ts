import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { shortcutText } from "./shortcuts.ts";

test("shortcuts use the keys of the system", () => {
  assert.equal(shortcutText("Export an image of the view (⇧⌘S)", true), "Export an image of the view (⇧⌘S)");
  assert.equal(shortcutText("Export an image of the view (⇧⌘S)", false), "Export an image of the view (Ctrl+Shift+S)");
  assert.equal(shortcutText("Search parts (⌘F)", false), "Search parts (Ctrl+F)");
  assert.equal(shortcutText("Show everything (⇧H)", false), "Show everything (Shift+H)");
});

test("no Mac keys are left in the page elsewhere", () => {
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(page, /⌘/);
  assert.doesNotMatch(shortcutText(page, false), /[⌘⇧⌃]/);
});
