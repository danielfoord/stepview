// Adds up the volume, area and centroid of placed bodies.

import * as THREE from "three";

/** Per body, in its own coordinates. Mirrors `src-tauri/loader/src/mass.rs`. */
export interface Mass {
  area: number;
  volume: number | null;
  centroid: [number, number, number] | null;
  openEdges: number;
  flippedEdges: number;
  exact: boolean;
  /** A cavity, already taken off the solid around it. */
  void: boolean;
}

export interface Total {
  area: number;
  /** Of the closed bodies; null if there are none. */
  volume: number | null;
  /** Null unless every body is closed. */
  centroid: THREE.Vector3 | null;
  exact: boolean;
  /** How many bodies have no volume; the mesh check shows why. */
  open: number;
}

export function total(bodies: { mass: Mass; matrix: THREE.Matrix4 }[]): Total {
  // Cavities on their own are shown as the space they enclose.
  const solids = bodies.filter((b) => !b.mass.void);
  const counted = solids.length ? solids : bodies;
  let open = 0;
  const moment = new THREE.Vector3();
  let area = 0;
  let volume = 0;
  let closed = 0;
  for (const { mass, matrix } of counted) {
    const scale = Math.cbrt(Math.abs(matrix.determinant()));
    area += mass.area * scale ** 2;
    if (mass.volume === null || !mass.centroid) {
      open++;
      continue;
    }
    closed++;
    const v = mass.volume * scale ** 3;
    volume += v;
    moment.addScaledVector(new THREE.Vector3(...mass.centroid).applyMatrix4(matrix), v);
  }
  return {
    area,
    volume: closed ? volume : null,
    centroid: closed && !open && volume > 0 ? moment.divideScalar(volume) : null,
    exact: counted.every((b) => b.mass.exact),
    open,
  };
}

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5 });

/** Rows for a properties panel. */
export function massRows(t: Total, units: string | null, point: (v: THREE.Vector3) => string): [string, string | null][] {
  const unit = units === "metre" ? "m" : units;
  const show = (v: number, power: string) => `${t.exact ? "" : "≈ "}${number.format(v)}${unit ? ` ${unit}${power}` : ""}`;
  const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
  return [
    ["Volume", t.volume === null ? "open mesh" : show(t.volume, "³")],
    ["Surface area", show(t.area, "²")],
    ["Centroid", t.centroid && point(t.centroid)],
    // What a volume leaves out.
    [t.volume === null ? "Not closed" : "Not in volume", t.open ? count(t.open, "open part") : null],
  ];
}
