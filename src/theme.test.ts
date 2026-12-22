import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isTheme, resolveTheme } from "./theme.ts";

test("system follows the system, light and dark do not", () => {
  assert.equal(resolveTheme("system", true), "light");
  assert.equal(resolveTheme("system", false), "dark");
  assert.equal(resolveTheme("light", false), "light");
  assert.equal(resolveTheme("dark", true), "dark");
});

test("only known settings are accepted", () => {
  assert.ok(isTheme("system") && isTheme("light") && isTheme("dark"));
  assert.ok(!isTheme(null) && !isTheme("") && !isTheme("blue"));
});

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
const block = (selector: string) => css.slice(css.indexOf(`${selector} {`), css.indexOf("\n}", css.indexOf(`${selector} {`)));
const COLOR = /#[0-9a-f]{3,8}\b|rgba?\(/i;

test("both themes define the same colours", () => {
  const names = (b: string) => [...b.matchAll(/(--[\w-]+):([^;]+);/g)].filter((m) => COLOR.test(m[2])).map((m) => m[1]).sort();
  const dark = names(block(":root"));
  assert.ok(dark.length > 30);
  assert.deepEqual(names(block(':root[data-theme="light"]')), dark);
});

test("rules use the theme's colours, not their own", () => {
  const light = block(':root[data-theme="light"]');
  const rules = css.slice(css.indexOf(light) + light.length);
  const own = rules.split("\n").filter((l) => COLOR.test(l) && !l.includes("/* both themes */"));
  assert.deepEqual(own, []);
});
