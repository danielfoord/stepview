// The grid under the model.

import * as THREE from "three";
import type { ViewColors } from "../theme";

/** A grid in round steps, for a model of this size. */
export function gridUnder(box: THREE.Box3, colors: ViewColors): THREE.GridHelper {
  const size = box.getSize(new THREE.Vector3());
  const span = Math.max(size.x, size.y) * 3 || 1;
  const step = Math.pow(10, Math.floor(Math.log10(span / 10)));
  const extent = Math.ceil(span / step / 2) * 2 * step;
  const divisions = Math.round(extent / step);
  const grid = new THREE.GridHelper(extent, divisions, colors.gridAxis, colors.grid);
  grid.rotation.x = Math.PI / 2; // XZ -> XY plane
  const c = box.getCenter(new THREE.Vector3());
  grid.position.set(
    Math.round(c.x / step) * step,
    Math.round(c.y / step) * step,
    box.min.z - size.z * 0.002,
  );
  const mat = grid.material as THREE.LineBasicMaterial;
  mat.transparent = true;
  mat.opacity = 0.55;
  mat.depthWrite = false;
  return grid;
}
