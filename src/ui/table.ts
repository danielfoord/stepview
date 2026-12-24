// Tables of properties, and what is in them: sizes, volumes and areas.

import * as THREE from "three";
import { massRows, total } from "../mass";
import { lengthFormat } from "../measure-math";
import type { MeshInfo } from "../viewer/scene";
import { files } from "./files";
import { viewer } from "./viewer";

export const fmt = new Intl.NumberFormat();

function fmtLen(v: number) {
  const units = files.active?.model?.header.units ?? "";
  const abs = Math.abs(v);
  const digits = abs >= 1000 ? 0 : abs >= 100 ? 1 : abs >= 1 ? 2 : 4;
  return `${v.toFixed(digits)}${units ? " " + units : ""}`;
}

export function dims(box: THREE.Box3) {
  if (box.isEmpty()) return "—";
  const s = box.getSize(new THREE.Vector3());
  return `${fmtLen(s.x)} × ${fmtLen(s.y)} × ${fmtLen(s.z)}`;
}

/** Volume, area and centroid of the given bodies as placed in the model. */
export function massOf(meshes: THREE.Mesh[]): [string, string | null][] {
  const m = files.active?.model;
  if (!m || !meshes.length) return [];
  const bodies = meshes.flatMap((x) => {
    const mass = m.header.shells[(x.userData as MeshInfo).shell].mass;
    return mass ? [{ mass, matrix: viewer.homeOf(x) }] : [];
  });
  if (bodies.length < meshes.length) return [];
  const len = lengthFormat(Math.max(...[...viewer.box.min.toArray(), ...viewer.box.max.toArray()].map(Math.abs)), null);
  return massRows(total(bodies), m.header.units, (v) => v.toArray().map(len).join(", "));
}

export function propsTable(rows: [string, string | number | Node | null | undefined][]) {
  const dl = document.createElement("dl");
  for (const [k, v] of rows) {
    if (v === null || v === undefined || v === "") continue;
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    if (v instanceof Node) {
      dd.append(v);
    } else {
      dd.textContent = typeof v === "number" ? fmt.format(v) : v;
      dd.title = String(v);
    }
    dl.append(dt, dd);
  }
  return dl;
}
