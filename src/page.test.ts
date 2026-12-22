import assert from "node:assert/strict";
import { test } from "node:test";
import { type Details, type Mark, contain, countParts, cover, layOut, mmPerUnit, scaleText, shorten, usualPaper, viewArea } from "./page.ts";

/** Every letter is half as wide as the text is high. */
const measure = (t: string, size: number) => [...t].length * size * 0.5 * (25.4 / 72);
const details: Details = { title: "Bracket", file: "bracket.step", date: "Dec 22, 2026", units: "mm", scale: "1:2", projection: "Orthographic", parts: [] };
const texts = (marks: Mark[]) => marks.flatMap((m) => (m.kind === "text" ? [m.text] : []));

test("scales as they are written on drawings", () => {
  assert.deepEqual([10, 1, 0.5, 0.01, 1 / 3.4217, 2.5].map(scaleText), ["10:1", "1:1", "1:2", "1:100", "1:3.42", "2.5:1"]);
  assert.deepEqual(["mm", "in", "m", null, "furlong"].map(mmPerUnit), [1, 25.4, 1000, null, null]);
});

test("the view fits into its area, or covers it, without changing shape", () => {
  const area = viewArea({ paper: "A4", landscape: true });
  assert.deepEqual(area, { x: 10, y: 10, w: 277, h: 168 });
  assert.deepEqual(contain(area, 1), { x: 64.5, y: 10, w: 168, h: 168 });
  assert.deepEqual(cover(area, 1), { x: 10, y: -44.5, w: 277, h: 277 });
});

test("a page has the view and a title block inside the paper", () => {
  const at = contain(viewArea({ paper: "Letter", landscape: false }), 1.5);
  const [page, ...more] = layOut({ paper: "Letter", landscape: false }, details, at, measure);
  assert.equal(more.length, 0);
  for (const t of ["Bracket", "bracket.step", "1:2", "Orthographic", "mm", "Dec 22, 2026", "Letter portrait", "1 of 1"]) assert.ok(texts(page.marks).includes(t), t);
  assert.equal(page.marks.filter((m) => m.kind === "view").length, 1);
  for (const m of page.marks) if (m.kind === "text") assert.ok(m.x >= 10 && m.x + measure(m.text, m.size) <= 205.91 && m.y < 269.4, JSON.stringify(m));
});

test("long texts are shortened to their cell", () => {
  const long = "A very long title ".repeat(20);
  const [page] = layOut({ paper: "A4", landscape: false }, { ...details, title: long, file: long }, viewArea({ paper: "A4", landscape: false }), measure);
  const cut = page.marks.filter((m) => m.kind === "text" && m.text.endsWith("…")) as Extract<Mark, { kind: "text" }>[];
  assert.equal(cut.length, 2);
  for (const m of cut) assert.ok(m.x + measure(m.text, m.size) <= 105);
  assert.equal(shorten("👍👍👍👍", measure("👍👍…", 9), 9, false, measure), "👍👍…");
  assert.equal(shorten("abc", 0, 9, false, measure), "…");
});

test("the parts list goes on as many pages as it needs", () => {
  const parts = Array.from({ length: 60 }, (_, i) => ({ name: `Part ${i + 1}`, count: i + 1, number: "", material: "Steel" }));
  const pages = layOut({ paper: "A4", landscape: true }, { ...details, parts }, viewArea({ paper: "A4", landscape: true }), measure);
  assert.equal(pages.length, 4); // 26 rows a page
  const listed = pages.slice(1).flatMap((p) => texts(p.marks)).filter((t) => t.startsWith("Part ") && /\d$/.test(t));
  assert.deepEqual(listed, parts.map((p) => p.name));
  assert.ok(texts(pages[3].marks).includes("4 of 4"));
  for (const p of pages) for (const m of p.marks) if (m.kind === "text" && m.text.startsWith("Part ")) assert.ok(m.y < 178);
});

test("equal parts are counted together", () => {
  const bolt = { name: "Bolt", number: "B-5", material: "Steel" };
  assert.deepEqual(countParts([bolt, { name: "Plate", number: "", material: "" }, bolt, { ...bolt, material: "Brass" }]).map((r) => [r.name, r.material, r.count]), [["Bolt", "Steel", 2], ["Plate", "", 1], ["Bolt", "Brass", 1]]);
});

test("the usual paper", () => {
  assert.deepEqual(["en-US", "fr-CA", "en-GB", "de", "es_MX"].map(usualPaper), ["Letter", "Letter", "A4", "A4", "Letter"]);
});
