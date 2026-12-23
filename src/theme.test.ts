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

/** A theme's variable as red, green and blue, laid over `under` if it is see-through. */
function rgb(theme: string, name: string, under: number[] = []): number[] {
  const value = new RegExp(`--${name}: ([^;]+);`).exec(block(theme))![1];
  if (value.startsWith("#")) return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
  const [r, g, b, a] = value.match(/[\d.]+/g)!.map(Number);
  return [r, g, b].map((v, i) => v * a + under[i] * (1 - a));
}
function contrast(a: number[], b: number[]) {
  const [low, high] = [a, b]
    .map((c) => c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)))
    .map(([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b)
    .sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

test("text can be read on the colours it is on", () => {
  for (const theme of [":root", ':root[data-theme="light"]']) {
    const panel = rgb(theme, "panel");
    const at = (text: string, on: string, under = panel): [string, number] => [`${theme} ${text} on ${on}`, contrast(rgb(theme, text), rgb(theme, on, under))];
    const pairs = [
      at("on-brand", "brand"),
      at("on-accent", "accent-2"),
      at("on-accent", "accent-2-hover"),
      at("on-text", "on"),
      at("text", "on"),
      at("muted", "on"),
      at("accent", "panel"),
      at("accent", "panel-2"),
      at("accent", "hover"),
      at("text", "panel-2"),
      at("text", "hover"),
      at("muted", "panel"),
      at("muted", "bg"),
      at("text", "select-soft"),
      at("text", "mark"),
      at("text", "mark", rgb(theme, "select-soft", panel)),
    ];
    if (process.env.SHOW_CONTRAST) for (const [name, c] of pairs) console.log(c.toFixed(2), name);
    for (const [name, c] of pairs) assert.ok(c >= 4.5, `${name}: ${c.toFixed(2)}`);
  }
});
