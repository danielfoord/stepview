// The toolbar: display modes and views, and showing what the current tab has.

import type { ViewName } from "../viewer/cameras";
import type { DisplayMode } from "../viewer/scene";
import { $, $$, toggle } from "./dom";
import { syncMeshButton } from "./export-mesh";
import { files, isMeshTab } from "./files";
import { stopPickingPlane } from "./section";
import { viewer } from "./viewer";
import { showAll } from "./visibility";

$("#btn-fit").addEventListener("click", () => viewer.fit());
$("#btn-showall").addEventListener("click", showAll);

/** Makes the toolbar show the current tab's display settings. */
export function syncToolbar() {
  $$("[data-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mode === viewer.mode));
  toggle("#btn-ortho", viewer.isOrtho);
  toggle("#btn-section", viewer.sectionOn);
  stopPickingPlane();
  $<HTMLButtonElement>("#btn-export").disabled = !files.active?.scene;
  syncMeshButton();
  const board = $("#btn-board");
  board.hidden = !files.active?.scene || !files.active.board;
  board.title = files.active?.board ? `Open ${files.active.board.split(/[\\/]/).pop()}, with the selected parts` : "";
  const sel = $<HTMLSelectElement>("#sel-quality");
  if (files.active) sel.value = files.active.quality;
  // Quality changes reload the current file, so wait until it has loaded.
  // The other formats are triangles already: quality does not apply.
  sel.disabled = !!files.active && (files.active.status === "loading" || isMeshTab(files.active));
  sel.parentElement!.title = files.active && isMeshTab(files.active)
    ? "Quality applies to STEP files; this one is triangles already"
    : "Tessellation quality (reloads the model)";
}

export function setMode(mode: DisplayMode) {
  viewer.setMode(mode);
  $$("[data-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
}
$$("[data-mode]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode as DisplayMode)));
$$("[data-view]").forEach((b) => b.addEventListener("click", () => viewer.setView(b.dataset.view as ViewName)));

$("#btn-ortho").addEventListener("click", () => viewer.setProjection(toggle("#btn-ortho")));
$("#btn-grid").addEventListener("click", () => viewer.setGrid(toggle("#btn-grid")));
