// What the lengths of an STL or OBJ file are in, as the user says.

import { $ } from "./dom";
import { files, MESH_UNITS, meshUnits } from "./files";
import { measureTool } from "./measure";
import { renderSelection } from "./selection";
import { renderStats } from "./stats";

$("#stats").addEventListener("change", (e) => {
  const select = e.target as HTMLSelectElement;
  const tab = files.active;
  if (select.id !== "mesh-units" || !tab) return;
  tab.units = meshUnits(select.value);
  localStorage.setItem(MESH_UNITS, select.value);
  if (tab.model) tab.model.header.units = tab.units;
  renderStats();
  renderSelection(tab.selNodes, tab.selMesh);
  measureTool.refresh();
  $("#mesh-units").focus();
});
