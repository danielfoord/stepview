// The Print / PDF dialog: draws the pages for its preview, and as a PDF.

import { invoke } from "@tauri-apps/api/core";
import { packImage } from "./export-image";
import { type Details, type Mark, MM_PER_POINT, type Measure, type Page } from "./page";
import { type Drawn, encode, type Picture, writePdf } from "./pdf";

const FONT = 'Helvetica, Arial, "Liberation Sans", sans-serif';
/** Pixels per millimetre of texts drawn as images: 600 per inch. */
const SHARP = 600 / 25.4;

const scratch = document.createElement("canvas").getContext("2d")!;

/** Measured large, because browsers round the widths of small texts. */
export const measure: Measure = (text, size, bold) => {
  scratch.font = `${bold ? "bold " : ""}100px ${FONT}`;
  return (scratch.measureText(text).width / 100) * size * MM_PER_POINT;
};

/** Draws a page at `scale` pixels per millimetre. */
export function drawPage(page: Page, canvas: HTMLCanvasElement, size: [number, number], scale: number, view: HTMLCanvasElement) {
  canvas.width = Math.round(size[0] * scale);
  canvas.height = Math.round(size[1] * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.lineCap = "square";
  ctx.imageSmoothingQuality = "high";
  for (const m of page.marks) {
    if (m.kind === "line") {
      ctx.lineWidth = m.width;
      ctx.beginPath();
      ctx.moveTo(m.x1, m.y1);
      ctx.lineTo(m.x2, m.y2);
      ctx.stroke();
    } else if (m.kind === "view") {
      ctx.save();
      ctx.beginPath();
      ctx.rect(m.clip.x, m.clip.y, m.clip.w, m.clip.h);
      ctx.clip();
      ctx.drawImage(view, m.at.x, m.at.y, m.at.w, m.at.h);
      ctx.restore();
    } else {
      write(ctx, m);
    }
  }
}

function write(ctx: CanvasRenderingContext2D, m: Extract<Mark, { kind: "text" }>) {
  const size = m.size * MM_PER_POINT;
  ctx.save();
  ctx.translate(m.x, m.y);
  ctx.scale(size / 100, size / 100);
  ctx.font = `${m.bold ? "bold " : ""}100px ${FONT}`;
  ctx.fillStyle = m.grey ? "#666" : "#000";
  ctx.fillText(m.text, 0, 0);
  ctx.restore();
}

export async function toPdf(pages: Page[], size: [number, number], view: HTMLCanvasElement, title: string): Promise<Uint8Array> {
  const drawn = new Map<Mark, Drawn>();
  for (const m of pages.flatMap((p) => p.marks)) {
    if (m.kind !== "text" || encode(m.text)) continue;
    const em = m.size * MM_PER_POINT;
    const box = { x: 0, y: -em, w: measure(m.text, m.size, m.bold) + em * 0.1, h: em * 1.35 };
    const canvas = document.createElement("canvas");
    // Only as much as fits above the line below it.
    drawPage({ marks: [{ ...m, x: 0, y: em }] }, canvas, [box.w, box.h], SHARP, view);
    drawn.set(m, { ...(await jpeg(canvas)), box });
  }
  return writePdf(pages, size, await jpeg(view), drawn, title, new Date());
}

async function jpeg(canvas: HTMLCanvasElement): Promise<Picture> {
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.95));
  if (blob?.type !== "image/jpeg") throw new Error("Could not encode the view.");
  return { jpeg: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
}

export const pdfName = (model: string) => `${model.replace(/\.[^.]+$/, "") || "view"}.pdf`;

/** Asks where to save the PDF; returns the path, or null if cancelled. */
export const savePdf = (pdf: Uint8Array, name: string) => invoke<string | null>("export_pdf", packImage(name, pdf));

/** Shows the system's print dialog for the PDF. */
export const printPdf = (pdf: Uint8Array, name: string) => invoke<void>("print_pdf", packImage(name, pdf));

export type { Details };
