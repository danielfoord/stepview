// The dialog for exporting an image.

import { composeImage, imageName, saveImage } from "../export-image";
import { viewColors } from "../theme";
import { $, dialogOpen } from "./dom";
import { files } from "./files";
import { measureTool } from "./measure";
import { toast } from "./toast";
import { viewer } from "./viewer";

const exportDialog = $<HTMLDialogElement>("#export");
const exportGrid = $<HTMLInputElement>("#export-grid");

export function showExport() {
  if (!files.active?.scene || dialogOpen()) return;
  const { x, y } = viewer.size;
  for (const o of $<HTMLSelectElement>("#export-scale").options) {
    const s = Number(o.value);
    o.textContent = `${s}× (${Math.floor(x * s)} × ${Math.floor(y * s)} pixels)`;
  }
  exportGrid.checked = viewer.showGrid;
  exportDialog.showModal();
}

async function exportImage() {
  if (!files.active) return;
  const name = imageName(files.active.name);
  try {
    const model = viewer.snapshot(Number($<HTMLSelectElement>("#export-scale").value), exportGrid.checked && viewer.showGrid);
    const transparent = $<HTMLInputElement>("#export-transparent").checked;
    const png = await composeImage(model, measureTool.overlay, transparent ? null : viewColors().background);
    const path = await saveImage(png, name);
    if (path) toast(`Saved ${path}`);
  } catch (e) {
    toast(`Could not export the image: ${e instanceof Error ? e.message : e}`, true);
  }
}
$("#btn-export").addEventListener("click", showExport);
$("#export-cancel").addEventListener("click", () => exportDialog.close());
$("#export-form").addEventListener("submit", exportImage);
