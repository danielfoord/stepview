import assert from "node:assert/strict";
import { test } from "node:test";
import type { Mark } from "./page.ts";
import { type Drawn, encode, writePdf } from "./pdf.ts";

const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0x0a, 0x0d, 0xff, 0xd9]);
const view = { jpeg, width: 4, height: 2 };
const text = (t: string): Mark => ({ kind: "text", x: 10, y: 20, size: 9, bold: false, grey: false, text: t });
const area = { x: 10, y: 10, w: 100, h: 50 };

test("texts in the encoding of the PDF's fonts", () => {
  assert.deepEqual(encode("Aé~"), [0x41, 0xe9, 0x7e]);
  assert.deepEqual(encode("€…–Ÿ"), [0x80, 0x85, 0x96, 0x9f]);
  assert.deepEqual([encode("部品"), encode("Ω"), encode("\n"), encode("\u0081")], [null, null, null, null]);
});

test("every offset in the file points at its object", () => {
  const odd = text("部品");
  const drawn = new Map<Mark, Drawn>([[odd, { ...view, box: { x: 0, y: -3, w: 8, h: 4 } }]]);
  const pages = [{ marks: [{ kind: "view", at: area, clip: area } as Mark, text("(a) \\ b"), odd] }, { marks: [text("2")] }];
  const pdf = writePdf(pages, [210, 297], view, drawn, "Träger 部", new Date("2026-12-22T10:00:00Z"));
  const raw = Buffer.from(pdf).toString("latin1");
  assert.match(raw, /^%PDF-1\.4\n/);
  const start = Number(raw.match(/startxref\n(\d+)\n%%EOF\n$/)![1]);
  assert.equal(raw.slice(start, start + 4), "xref");
  const rows = [...raw.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  assert.equal(rows.length, 11); // 5, two images, two pages of two
  rows.forEach((at, i) => assert.ok(raw.startsWith(`${i + 1} 0 obj\n`, at), `object ${i + 1}`));
  for (const m of raw.matchAll(/\/Length (\d+)>>\nstream\n/g)) assert.equal(raw.slice(m.index + m[0].length + Number(m[1])).slice(0, 10), "\nendstream");
  assert.match(raw, /\/Count 2\/Kids\[8 0 R 10 0 R\]/);
  assert.match(raw, /\/MediaBox\[0 0 595\.276 841\.89\]/);
  // Text is written in hexadecimal, so that no character needs escaping.
  assert.ok(raw.includes(`<${Buffer.from("(a) \\ b").toString("hex")}> Tj`));
  assert.ok(raw.includes("/I1 Do") && raw.includes("/CreationDate(D:20261222100000Z)"));
});
