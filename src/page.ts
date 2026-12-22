// The layout of a printed page: the view in a frame, a title block below it, and
// optionally a parts list on pages of its own. In millimetres from the top left.

export type Mark =
  | { kind: "text"; x: number; y: number; size: number; bold: boolean; grey: boolean; text: string }
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; width: number }
  /** The view, placed at `at` and cut off at `clip`. */
  | { kind: "view"; at: Box; clip: Box };

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Page {
  marks: Mark[];
}

export const PAPERS = { A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4], Tabloid: [279.4, 431.8] } as const;
export type Paper = keyof typeof PAPERS;

export interface Sheet {
  paper: Paper;
  landscape: boolean;
}

export interface PartRow {
  name: string;
  count: number;
  number: string;
  material: string;
}

export interface Details {
  title: string;
  file: string;
  date: string;
  units: string;
  scale: string;
  projection: string;
  parts: PartRow[];
}

/** Width of a text in millimetres; `size` is in points, as on the marks. */
export type Measure = (text: string, size: number, bold: boolean) => number;

const MARGIN = 10;
const PAD = 2;
/** Of each of the two rows of the title block. */
const ROW = 11;
const LINE = 6;
export const MM_PER_POINT = 25.4 / 72;

export function paperSize({ paper, landscape }: Sheet): [number, number] {
  const [w, h] = PAPERS[paper];
  return landscape ? [h, w] : [w, h];
}

/** Letter where people use it, A4 everywhere else. */
export const usualPaper = (locale: string): Paper => (/[-_](US|CA|MX|CO|CL|PH)\b/i.test(locale) ? "Letter" : "A4");

/** Where the view goes. */
export function viewArea(sheet: Sheet): Box {
  const [w, h] = paperSize(sheet);
  return { x: MARGIN, y: MARGIN, w: w - 2 * MARGIN, h: h - 2 * MARGIN - 2 * ROW };
}

/** The largest place in the area for a view of this shape. */
export function contain(area: Box, aspect: number): Box {
  const w = Math.min(area.w, area.h * aspect);
  return centre(area, w, w / aspect);
}

/** The smallest place for a view of this shape that covers the area. */
export function cover(area: Box, aspect: number): Box {
  const w = Math.max(area.w, area.h * aspect);
  return centre(area, w, w / aspect);
}

const centre = (a: Box, w: number, h: number): Box => ({ x: a.x + (a.w - w) / 2, y: a.y + (a.h - h) / 2, w, h });

/** Millimetres per unit; null for a unit that isn't known. */
export function mmPerUnit(units: string | null): number | null {
  const sizes: Record<string, number> = {
    nm: 1e-6, "µm": 1e-3, mm: 1, cm: 10, centimetre: 10, centimeter: 10, dm: 100, m: 1000, metre: 1000, meter: 1000, km: 1e6, in: 25.4, ft: 304.8,
  };
  return (units && sizes[units]) || null;
}

/** `ratio` is the length on paper of a length of 1. */
export function scaleText(ratio: number): string {
  const short = (v: number) => String(Number(v.toPrecision(3)));
  return ratio >= 1 ? `${short(ratio)}:1` : `1:${short(1 / ratio)}`;
}

/** Shortened to the width with an ellipsis. */
export function shorten(text: string, width: number, size: number, bold: boolean, measure: Measure): string {
  if (measure(text, size, bold) <= width) return text;
  const chars = [...text];
  let [low, high] = [0, chars.length];
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (measure(`${chars.slice(0, mid).join("").trimEnd()}…`, size, bold) <= width) low = mid;
    else high = mid - 1;
  }
  return `${chars.slice(0, low).join("").trimEnd()}…`;
}

/** `view` is where the view goes, which can be larger than its area. */
export function layOut(sheet: Sheet, d: Details, view: Box, measure: Measure): Page[] {
  const [width, height] = paperSize(sheet);
  const area = viewArea(sheet);
  const perPage = Math.floor((area.h - PAD) / LINE) - 1;
  const lists: PartRow[][] = [];
  for (let i = 0; i < d.parts.length; i += perPage) lists.push(d.parts.slice(i, i + perPage));
  const count = 1 + lists.length;

  const page = (number: number): Page => {
    const marks: Mark[] = [];
    const line = (x1: number, y1: number, x2: number, y2: number, w = 0.25) => marks.push({ kind: "line", x1, y1, x2, y2, width: w });
    const text = (s: string, x: number, y: number, room: number, size: number, o: { bold?: boolean; grey?: boolean; right?: boolean } = {}) => {
      const bold = !!o.bold;
      const t = shorten(s, room, size, bold, measure);
      if (t) marks.push({ kind: "text", x: o.right ? x + room - measure(t, size, bold) : x, y, size, bold, grey: !!o.grey, text: t });
    };

    if (number === 1) marks.push({ kind: "view", at: view, clip: area });
    else partsTable(lists[number - 2], (number - 2) * perPage, area, line, text);

    // Frame and title block.
    const [left, right, top, bottom] = [MARGIN, width - MARGIN, height - MARGIN - 2 * ROW, height - MARGIN];
    for (const [x1, y1, x2, y2] of [[left, MARGIN, right, MARGIN], [left, bottom, right, bottom], [left, MARGIN, left, bottom], [right, MARGIN, right, bottom]]) line(x1, y1, x2, y2, 0.5);
    line(left, top, right, top, 0.5);
    const split = left + (right - left) * 0.5;
    line(split, top, split, bottom);
    line(split, top + ROW, right, top + ROW);
    const cell = (label: string, value: string, x: number, y: number, w: number, size = 9, bold = false) => {
      text(label, x + PAD, y + 3.6, w - 2 * PAD, 6, { grey: true });
      text(value, x + PAD, y + 8.4, w - 2 * PAD, size, { bold });
    };
    text("Title", left + PAD, top + 3.6, split - left - 2 * PAD, 6, { grey: true });
    text(d.title, left + PAD, top + 10.6, split - left - 2 * PAD, 14, { bold: true });
    text("File", left + PAD, top + 15, split - left - 2 * PAD, 6, { grey: true });
    text(d.file, left + PAD, top + 19.6, split - left - 2 * PAD, 9);
    const third = (right - split) / 3;
    const cells = [["Scale", d.scale], ["Projection", d.projection], ["Units", d.units], ["Date", d.date], ["Paper", `${sheet.paper} ${sheet.landscape ? "landscape" : "portrait"}`], ["Sheet", `${number} of ${count}`]];
    cells.forEach(([label, value], i) => {
      const [x, y] = [split + (i % 3) * third, top + Math.floor(i / 3) * ROW];
      cell(label, value, x, y, third);
      if (i % 3) line(x, y, x, y + ROW);
    });
    return { marks };
  };
  return Array.from({ length: count }, (_, i) => page(i + 1));
}

type Put = (s: string, x: number, y: number, room: number, size: number, o?: { bold?: boolean; grey?: boolean; right?: boolean }) => void;

function partsTable(rows: PartRow[], before: number, area: Box, line: (x1: number, y1: number, x2: number, y2: number) => void, text: Put) {
  const shares = [0.07, 0.4, 0.2, 0.23, 0.1];
  const write = (cells: string[], y: number, bold: boolean) => {
    let x = area.x;
    cells.forEach((c, i) => {
      const w = shares[i] * area.w;
      text(c, x + PAD, y + 4.2, w - 2 * PAD, 9, { bold, right: i === 0 || i === 4 });
      x += w;
    });
    line(area.x, y + LINE, area.x + area.w, y + LINE);
  };
  write(["No.", "Part", "Part number", "Material", "Quantity"], area.y, true);
  rows.forEach((r, i) => write([String(before + i + 1), r.name, r.number, r.material, String(r.count)], area.y + (i + 1) * LINE, false));
}

/** Equal parts together, in the order they first appear. */
export function countParts(parts: Omit<PartRow, "count">[]): PartRow[] {
  const rows = new Map<string, PartRow>();
  for (const p of parts) {
    const key = JSON.stringify([p.name, p.number, p.material]);
    const row = rows.get(key);
    if (row) row.count++;
    else rows.set(key, { ...p, count: 1 });
  }
  return [...rows.values()];
}
