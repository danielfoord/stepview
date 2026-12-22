import { invoke } from "@tauri-apps/api/core";

export interface ImageOptions {
  /** Pixels per CSS pixel of the viewport. */
  scale: number;
  transparent: boolean;
  grid: boolean;
}

/** Suggested file name: the model's, with `.png` for its extension. */
export function imageName(model: string): string {
  return `${model.replace(/\.[^.]+$/, "") || "view"}.png`;
}

/** The body `export_image` and the PDF commands (src-tauri/src) expect. */
export function packImage(name: string, png: Uint8Array): Uint8Array {
  const n = new TextEncoder().encode(name);
  const body = new Uint8Array(4 + n.length + png.length);
  new DataView(body.buffer).setUint32(0, n.length, true);
  body.set(n, 4);
  body.set(png, 4 + n.length);
  return body;
}

/** As `composeCanvas`, as a PNG. */
export async function composeImage(...args: Parameters<typeof composeCanvas>) {
  const out = await composeCanvas(...args);
  return new Promise<Blob>((resolve, reject) =>
    out.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the image."))), "image/png"),
  );
}

/**
 * Puts the viewport's background (its three colours, or null for transparent)
 * behind the rendered model and the measurement (if any) over it. Reads the
 * measurement before it first waits, so the page can change right after the call.
 */
export async function composeCanvas(model: HTMLCanvasElement, overlay: SVGSVGElement | null, background: readonly [string, string, string] | null) {
  const { width: w, height: h } = model;
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d")!;
  if (background) {
    // The gradient of #viewport in styles.css. A CSS ellipse reaches the
    // farthest corner: √2 times as far as the farthest sides.
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    const [middle, between, edge] = background;
    g.addColorStop(0, middle);
    g.addColorStop(0.45, between);
    g.addColorStop(1, edge);
    ctx.save();
    ctx.translate(w * 0.5, h * 0.35);
    ctx.scale(w * 0.5 * Math.SQRT2, h * 0.65 * Math.SQRT2);
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  ctx.drawImage(model, 0, 0);
  if (overlay?.childElementCount) ctx.drawImage(await svgImage(overlay, w, h), 0, 0, w, h);
  return out;
}

const STYLES = [
  "fill", "stroke", "stroke-width", "stroke-dasharray", "opacity",
  "font-family", "font-size", "font-weight", "text-anchor",
];

/** An SVG element as an image. The page's styles don't reach into it, so they are copied in. */
async function svgImage(svg: SVGSVGElement, w: number, h: number) {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const from = [...svg.children];
  [...copy.children].forEach((el, i) => {
    const s = getComputedStyle(from[i]);
    for (const k of STYLES) (el as SVGElement).style.setProperty(k, s.getPropertyValue(k));
  });
  copy.querySelectorAll(".measure-hover").forEach((el) => el.remove());
  copy.setAttribute("viewBox", `0 0 ${svg.clientWidth} ${svg.clientHeight}`);
  copy.setAttribute("width", String(w));
  copy.setAttribute("height", String(h));
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
  await img.decode();
  return img;
}

/** Asks where to save the image; returns the path, or null if cancelled. */
export async function saveImage(png: Blob, name: string): Promise<string | null> {
  return invoke<string | null>("export_image", packImage(name, new Uint8Array(await png.arrayBuffer())));
}
