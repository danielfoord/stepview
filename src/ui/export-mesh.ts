// The dialog for exporting a mesh.

import { listen } from "@tauri-apps/api/event";
import { type MeshFormat, meshName, meshNote, meshSummary, saveMesh } from "../export-mesh";
import { collectMeshes, type MeshInfo } from "../viewer/scene";
import { $, dialogOpen } from "./dom";
import { files, isMeshTab, root } from "./files";
import type { Progress } from "./progress";
import { fmt } from "./table";
import { toast } from "./toast";
import { viewer } from "./viewer";

const meshDialog = $<HTMLDialogElement>("#export-mesh");
const meshParts = $<HTMLSelectElement>("#mesh-parts");
const meshFormat = $<HTMLSelectElement>("#mesh-format");
const meshQuality = $<HTMLSelectElement>("#mesh-quality");
const meshSeparate = $<HTMLInputElement>("#mesh-separate");

/** One export at a time. */
let exportingMesh = false;

export function syncMeshButton() {
  $<HTMLButtonElement>("#btn-export-mesh").disabled = !files.active?.scene || exportingMesh;
}

function meshBodies(which: string): number[] {
  const r = root();
  if (!r) return [];
  const meshes = which === "selected" ? viewer.selection : collectMeshes(r).filter((m) => m.visible);
  return meshes.map((m) => (m.userData as MeshInfo).body);
}

export function showMeshExport() {
  if (!files.active?.scene || dialogOpen() || exportingMesh) return;
  if (files.active.stale) {
    toast(`${files.active.name} has changed on disk. Reload it, then export.`, true);
    return;
  }
  for (const o of meshParts.options) {
    const n = meshBodies(o.value).length;
    o.textContent = `${o.value === "visible" ? "All visible" : "Selected"} (${fmt.format(n)} ${n === 1 ? "body" : "bodies"})`;
    o.disabled = !n;
  }
  meshParts.value = meshParts.options[0].disabled ? "selected" : "visible";
  $("#mesh-quality-field").hidden = isMeshTab(files.active);
  meshQuality.value = files.active.quality;
  syncMeshDialog();
  meshDialog.showModal();
}

function syncMeshDialog() {
  $("#mesh-note").textContent = meshNote(meshFormat.value as MeshFormat, meshSeparate.checked, files.active?.model?.header.units ?? null);
  $<HTMLButtonElement>("#export-mesh-ok").disabled = !meshBodies(meshParts.value).length;
}

async function exportMesh() {
  if (!files.active?.model || exportingMesh) return;
  const { path, name, model } = files.active;
  const format = meshFormat.value as MeshFormat;
  exportingMesh = true;
  syncMeshButton();
  try {
    const written = await saveMesh(path, meshName(name, format), {
      format,
      quality: meshQuality.value,
      separate: meshSeparate.checked,
      bodies: meshBodies(meshParts.value),
      total: model.header.bodies,
      units: model.header.units,
    });
    if (written) toast(meshSummary(written));
  } catch (e) {
    toast(`Could not export the mesh: ${e instanceof Error ? e.message : e}`, true);
  } finally {
    exportingMesh = false;
    syncMeshButton();
  }
}

listen<Progress>("export-progress", ({ payload }) => {
  if (!exportingMesh) return;
  const share = payload.stage === "meshing" && payload.total ? ` ${Math.round((payload.done / payload.total) * 100)}%` : "";
  toast(payload.stage === "packing" ? "Exporting: writing the file…" : `Exporting: ${payload.stage}…${share}`, false, true);
});

$("#btn-export-mesh").addEventListener("click", showMeshExport);
$("#export-mesh-cancel").addEventListener("click", () => meshDialog.close());
$("#export-mesh-form").addEventListener("submit", exportMesh);
$("#export-mesh-form").addEventListener("change", syncMeshDialog);
