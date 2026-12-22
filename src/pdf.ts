// Writes pages as a PDF: lines and text as such, the view as a JPEG image.

import type { Box, Mark, Page } from "./page";

const POINTS = 72 / 25.4;

export interface Picture {
  jpeg: Uint8Array;
  width: number;
  height: number;
}

/** A text drawn as an image, for scripts that the PDF's own fonts don't have. */
export interface Drawn extends Picture {
  /** Its place relative to the start of the text's baseline, in millimetres. */
  box: Box;
}

/** What the upper half of Windows-1252 has besides Latin-1. */
const WINDOWS = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

/** The text in the encoding of the PDF's own fonts; null if it has other letters. */
export function encode(text: string): number[] | null {
  const out: number[] = [];
  for (const c of text) {
    const code = c.codePointAt(0)!;
    const windows = WINDOWS.indexOf(c);
    if ((code >= 0x20 && code < 0x7f) || (code >= 0xa0 && code <= 0xff)) out.push(code);
    else if (windows >= 0 && code > 0xff) out.push(0x80 + windows);
    else return null;
  }
  return out;
}

const hex = (bytes: number[]) => `<${bytes.map((b) => b.toString(16).padStart(2, "0")).join("")}>`;
/** For the document's properties: UTF-16 with a byte order mark. */
const unicode = (s: string) => hex([0xfe, 0xff, ...Array.from({ length: s.length }, (_, i) => [s.charCodeAt(i) >> 8, s.charCodeAt(i) & 255]).flat()]);
const n = (v: number) => String(Number(v.toFixed(3)));

/** `size` is that of the paper in millimetres; `drawn` has the texts that `encode` can't. */
export function writePdf(pages: Page[], size: [number, number], view: Picture, drawn: Map<Mark, Drawn>, title: string, date: Date): Uint8Array {
  const [width, height] = size.map((v) => v * POINTS);
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const offsets: number[] = [];
  const write = (s: string | Uint8Array) => {
    const b = typeof s === "string" ? encoder.encode(s) : s;
    chunks.push(b);
    length += b.length;
  };
  const object = (id: number, dictionary: string, stream?: Uint8Array) => {
    offsets[id] = length;
    write(`${id} 0 obj\n${stream ? `${dictionary.slice(0, -2)}/Length ${stream.length}>>\nstream\n` : dictionary}`);
    if (stream) {
      write(stream);
      write("\nendstream");
    }
    write("\nendobj\n");
  };

  // 1 catalogue, 2 page tree, 3 and 4 fonts, 5 properties, then the images and the pages.
  const images: Picture[] = [view, ...drawn.values()];
  const nameOf = new Map<Picture, string>(images.map((p, i) => [p, `I${i}`]));
  const firstPage = 6 + images.length;
  write("%PDF-1.4\n");
  write(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // says that the file is binary
  object(1, "<</Type/Catalog/Pages 2 0 R>>");
  object(2, `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${firstPage + 2 * i} 0 R`).join(" ")}]>>`);
  object(3, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>");
  object(4, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>");
  const stamp = date.toISOString().replace(/\D/g, "").slice(0, 14);
  object(5, `<</Title ${unicode(title)}/Producer(StepView)/CreationDate(D:${stamp}Z)>>`);
  images.forEach((p, i) =>
    object(6 + i, `<</Type/XObject/Subtype/Image/Width ${p.width}/Height ${p.height}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode>>`, p.jpeg),
  );

  const place = (p: Picture, b: Box) => `q ${n(b.w * POINTS)} 0 0 ${n(b.h * POINTS)} ${n(b.x * POINTS)} ${n(height - (b.y + b.h) * POINTS)} cm /${nameOf.get(p)} Do Q`;
  const draw = (m: Mark): string => {
    switch (m.kind) {
      case "line":
        return `${n(m.width * POINTS)} w ${n(m.x1 * POINTS)} ${n(height - m.y1 * POINTS)} m ${n(m.x2 * POINTS)} ${n(height - m.y2 * POINTS)} l S`;
      case "view": {
        const c = m.clip;
        return `q ${n(c.x * POINTS)} ${n(height - (c.y + c.h) * POINTS)} ${n(c.w * POINTS)} ${n(c.h * POINTS)} re W n ${place(view, m.at)} Q`;
      }
      case "text": {
        const image = drawn.get(m);
        if (image) return place(image, { ...image.box, x: m.x + image.box.x, y: m.y + image.box.y });
        return `BT ${m.grey ? "0.4 g" : "0 g"} /${m.bold ? "F2" : "F1"} ${n(m.size)} Tf ${n(m.x * POINTS)} ${n(height - m.y * POINTS)} Td ${hex(encode(m.text) ?? [])} Tj ET`;
      }
    }
  };
  const resources = `<</Font<</F1 3 0 R/F2 4 0 R>>/XObject<<${images.map((_, i) => `/I${i} ${6 + i} 0 R`).join("")}>>>>`;
  pages.forEach((page, i) => {
    const id = firstPage + 2 * i;
    object(id, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${n(width)} ${n(height)}]/Resources${resources}/Contents ${id + 1} 0 R>>`);
    // Square ends make the corners of the frame meet.
    object(id + 1, "<<>>", encoder.encode(`2 J\n${page.marks.map(draw).join("\n")}`));
  });

  const start = length;
  const count = offsets.length;
  write(`xref\n0 ${count}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
  write(`trailer\n<</Size ${count}/Root 1 0 R/Info 5 0 R>>\nstartxref\n${start}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
