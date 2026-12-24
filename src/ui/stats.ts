// The panels about the whole model: its properties, and the mesh check.

import * as THREE from "three";
import { isMesh, lacksUnits } from "../formats";
import { report } from "../mesh-check";
import { countLeaves } from "../tree";
import { collectMeshes, type MeshInfo } from "../viewer/scene";
import { $, toggle } from "./dom";
import { files, root, type Tab } from "./files";
import { dims, fmt, massOf, propsTable } from "./table";
import { viewer } from "./viewer";

/** Has the user say what the lengths of an STL or OBJ file are in. */
function unitsChoice(tab: Tab) {
  const select = document.createElement("select");
  select.id = "mesh-units";
  select.title = "This file doesn't say what its lengths are in";
  select.setAttribute("aria-label", "Units");
  for (const [value, label] of [["", "not set"], ["mm", "mm"], ["cm", "cm"], ["m", "m"], ["in", "inch"]]) {
    select.add(new Option(label, value, false, value === (tab.units ?? "")));
  }
  return select;
}

function renderCheck(meshes: THREE.Mesh[]) {
  const shells = files.active?.model?.header.shells;
  const checks = meshes.flatMap((m) => shells?.[(m.userData as MeshInfo).shell].check ?? []);
  const button = $<HTMLButtonElement>("#btn-problems");
  button.disabled = true;
  if (!checks.length) {
    $("#check").innerHTML = '<p class="muted">—</p>';
    return;
  }
  const r = report(checks, isMesh(files.active?.model?.header.format));
  button.disabled = !r.edges;
  const verdict = document.createElement("p");
  verdict.textContent = r.problems.length ? "This mesh has problems:" : "No problems found.";
  const table = propsTable([...r.problems.map((p): [string, number] => [p.label, p.value]), ["Shells", r.shells]]);
  r.problems.forEach((p, i) => {
    const dt = table.children[2 * i] as HTMLElement;
    dt.title = p.hint;
    if (!p.edges) return;
    const swatch = document.createElement("span");
    swatch.className = `swatch ${p.edges}`;
    dt.prepend(swatch);
  });
  $("#check").replaceChildren(verdict, table);
}

$("#btn-problems").addEventListener("click", () => {
  viewer.setProblems(toggle("#btn-problems"));
  $("#btn-problems").setAttribute("aria-pressed", String(viewer.showProblems));
});

export function renderStats() {
  const m = files.active?.model;
  const r = root();
  if (!files.active || !m || !r) {
    $("#stats").innerHTML = '<p class="muted">—</p>';
    renderCheck([]);
    return;
  }
  const h = m.header;
  const mesh = isMesh(h.format);
  const meshes = collectMeshes(r);
  const tris = meshes.reduce((s, x) => s + (x.userData as MeshInfo).triangles, 0);
  const visible = meshes.filter((x) => x.visible);
  renderCheck(visible);
  const failedFaces = h.shells.reduce((s, x) => s + x.failedFaces, 0);
  const faces = h.shells.reduce((s, x) => s + x.faces, 0);
  $("#stats").replaceChildren(
    propsTable([
      ["File", h.fileName],
      [mesh ? "Format" : "Schema", h.schema],
      [h.format === "stl" ? "Header" : "Created by", h.originatingSystem],
      ["Units", lacksUnits(h.format) ? unitsChoice(files.active) : (h.units ?? "unknown")],
      ["Size", dims(viewer.box)],
      ...massOf(visible),
      ["Volume and area of", visible.length && visible.length < meshes.length ? "visible parts" : null],
      ["Parts", countLeaves(r)],
      [h.format === "stl" ? "Solids" : mesh ? "Unique meshes" : "Unique bodies", h.shells.length],
      ["B-rep faces", mesh ? null : faces],
      ["Triangles", tris],
      ["Failed faces", failedFaces || null],
      [h.format === "stl" ? "Empty solids" : mesh ? "Empty meshes" : "Failed bodies", h.failedShells || null],
      ["Parse", `${fmt.format(h.parseMs)} ms`],
      [mesh ? "Mesh prep" : "Tessellate", `${fmt.format(h.meshMs)} ms`],
      ["Total load", `${fmt.format(Math.round(files.active.loadMs))} ms`],
      ["Payload", `${(m.bytes / 1e6).toFixed(2)} MB`],
    ]),
  );
}
