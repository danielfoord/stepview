// The dialog for printing.

import { composeCanvas } from "../export-image";
import { type Box, contain, cover, layOut, mmPerUnit, type Page, type Paper, PAPERS, paperSize, scaleText, type Sheet, usualPaper, viewArea } from "../page";
import { drawPage, measure, pdfName, printPdf, savePdf, toPdf } from "../print";
import { viewColors } from "../theme";
import { $, canPrint, dialogOpen } from "./dom";
import { files } from "./files";
import { measureTool } from "./measure";
import { shownParts } from "./parts";
import { fmt } from "./table";
import { toast } from "./toast";
import { viewer } from "./viewer";

const printDialog = $<HTMLDialogElement>("#print");
const printPaper = $<HTMLSelectElement>("#print-paper");
const printLayout = $<HTMLSelectElement>("#print-layout");
const printScale = $<HTMLSelectElement>("#print-scale");
const printParts = $<HTMLInputElement>("#print-parts");
const printGrid = $<HTMLInputElement>("#print-grid");
const printName = $<HTMLInputElement>("#print-name");
const PRINT_PAPER = "print-paper";

/** Length on paper per length; more than fit are of no use. */
const PRINT_SCALES = [10, 5, 2, 1, 1 / 2, 1 / 5, 1 / 10, 1 / 20, 1 / 50, 1 / 100];

/** For the view on paper; screens show about 100. */
const PRINT_DPI = 240;
const PREVIEW_DPI = 60;
let printPage = 0;

/** Only the latest preview counts. */
let previews = 0;

export function showPrint() {
  if (!files.active?.scene || dialogOpen()) return;
  const saved = localStorage.getItem(PRINT_PAPER);
  printPaper.value = saved && saved in PAPERS ? saved : usualPaper(navigator.language);
  const size = viewer.size;
  printLayout.value = size.x >= size.y ? "landscape" : "portrait";
  printName.value = files.active.name.replace(/\.[^.]+$/, "");
  const units = mmPerUnit(files.active.model?.header.units ?? null);
  printScale.replaceChildren(new Option("Fit to page", "fit"));
  if (viewer.orthoHeight && units) for (const s of PRINT_SCALES) printScale.add(new Option(scaleText(s), String(s)));
  printScale.disabled = printScale.options.length === 1;
  const rows = shownParts();
  printParts.nextElementSibling!.textContent = `Parts list (${fmt.format(rows.length)} ${rows.length === 1 ? "row" : "rows"})`;
  printPage = 0;
  $("#print-ok").hidden = !canPrint;
  $("#print-save").classList.toggle("primary", !canPrint);
  printDialog.showModal();
  previewPrint();
}

interface Printed {
  pages: Page[];
  size: [number, number];
  view: HTMLCanvasElement;
  title: string;
  /** The model goes past the edge of the paper at this scale. */
  cut: boolean;
}

/** The pages as the dialog says, with the view at this resolution. */
async function makePages(dpi: number): Promise<Printed | null> {
  const header = files.active?.model?.header;
  if (!files.active || !header) return null;
  const sheet: Sheet = { paper: printPaper.value as Paper, landscape: printLayout.value === "landscape" };
  const area = viewArea(sheet);
  const { x: w, y: h } = viewer.size;
  const unit = mmPerUnit(header.units);
  const fit = printScale.value === "fit";
  const at: Box = (fit ? contain : cover)(area, w / h);
  const shown = viewer.orthoHeight;
  // Units of the model from top to bottom of the view on paper.
  const units = !shown ? null : fit || !unit ? shown : at.h / (unit * Number(printScale.value));
  const reach = viewer.reach();
  const perUnit = units ? at.h / units : 0;
  const cut = !fit && (reach.x * perUnit > area.w / 2 + 0.1 || reach.y * perUnit > area.h / 2 + 0.1);

  // The light theme, for a moment that is never painted.
  const html = document.documentElement;
  const theme = html.dataset.theme;
  let composed: Promise<HTMLCanvasElement>;
  html.dataset.theme = "light";
  try {
    composed = viewer.onPaper(viewColors(), fit ? null : units, () => {
      const model = viewer.snapshot(Math.max(0.2, (at.w / 25.4) * dpi) / w, printGrid.checked);
      return composeCanvas(model, measureTool.overlay, ["#fff", "#fff", "#fff"]);
    });
  } finally {
    if (theme) html.dataset.theme = theme;
    else delete html.dataset.theme;
  }
  const title = printName.value.trim() || files.active.name;
  const pages = layOut(sheet, {
    title,
    file: files.active.name,
    date: new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date()),
    units: header.units ?? "not set",
    scale: units && unit ? scaleText(perUnit / unit) : "Not to scale",
    projection: shown ? "Orthographic" : "Perspective",
    parts: printParts.checked ? shownParts() : [],
  }, at, measure);
  return { pages, size: paperSize(sheet), view: await composed, title, cut };
}

async function previewPrint() {
  const id = ++previews;
  const made = await makePages(PREVIEW_DPI * devicePixelRatio).catch((e) => void toast(`Could not draw the page: ${e}`, true));
  if (!made || id !== previews) return;
  const { pages, size, view, cut } = made;
  printPage = Math.min(printPage, pages.length - 1);
  drawPage(pages[printPage], $<HTMLCanvasElement>("#print-page"), size, (PREVIEW_DPI / 25.4) * devicePixelRatio * 1.2, view);
  $("#print-pages").hidden = pages.length === 1;
  $("#print-number").textContent = `Page ${printPage + 1} of ${pages.length}`;
  $<HTMLButtonElement>("#print-back").disabled = !printPage;
  $<HTMLButtonElement>("#print-next").disabled = printPage === pages.length - 1;
  $("#print-note").textContent = cut
    ? "At this scale the model goes past the edge of the paper."
    : !viewer.orthoHeight
      ? "For a drawing to scale, turn on Ortho first."
      : !mmPerUnit(files.active?.model?.header.units ?? null)
        ? "For a drawing to scale, set the units of the file first."
        : printScale.value !== "fit"
          ? "Print at 100% to keep the scale."
          : "";
}

async function finishPrint(print: boolean) {
  const name = files.active && pdfName(files.active.name);
  if (!name) return;
  try {
    const made = makePages(PRINT_DPI); // takes the view before the tab can change
    printDialog.close();
    const { pages, size, view, title } = (await made)!;
    const pdf = await toPdf(pages, size, view, title);
    if (print) await printPdf(pdf, name);
    else {
      const path = await savePdf(pdf, name);
      if (path) toast(`Saved ${path}`);
    }
  } catch (e) {
    toast(`Could not ${print ? "print" : "save the PDF"}: ${e instanceof Error ? e.message : e}`, true);
  }
}
$("#print-form").addEventListener("input", previewPrint);
printPaper.addEventListener("change", () => localStorage.setItem(PRINT_PAPER, printPaper.value));
$("#print-back").addEventListener("click", () => (printPage--, previewPrint()));
$("#print-next").addEventListener("click", () => (printPage++, previewPrint()));
$("#print-cancel").addEventListener("click", () => printDialog.close());
$("#print-save").addEventListener("click", () => finishPrint(false));

$("#print-form").addEventListener("submit", (e) => {
  e.preventDefault();
  finishPrint(canPrint);
});
