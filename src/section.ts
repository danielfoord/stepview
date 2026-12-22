// Section planes, and which bodies are solid where a plane cuts them.

import * as THREE from "three";

export type Axis = "x" | "y" | "z";

export const MAX_PLANES = 3;

export interface SectionPlane {
  /** Null if it was taken from a face. */
  axis: Axis | null;
  /** Points to the side that is cut away, unless flipped. */
  normal: [number, number, number];
  flip: boolean;
  /** 0..1 across the model along `normal`. */
  pos: number;
}

export function axisPlane(axis: Axis): SectionPlane {
  return { axis, normal: [+(axis === "x"), +(axis === "y"), +(axis === "z")], flip: false, pos: 0.5 };
}

/** A plane on a flat spot of the model, cutting away what is in front of it. */
export function facePlane(point: THREE.Vector3, normal: THREE.Vector3, box: THREE.Box3): SectionPlane {
  const n = normal.clone().normalize();
  const [min, max] = extent(n, box);
  const pos = max > min ? THREE.MathUtils.clamp((n.dot(point) - min) / (max - min), 0, 1) : 0.5;
  return { axis: null, normal: [n.x, n.y, n.z], flip: false, pos };
}

/** Another plane for these, along the first axis that has none. */
export function nextPlane(planes: SectionPlane[]): SectionPlane {
  return axisPlane((["x", "y", "z"] as const).find((a) => planes.every((p) => p.axis !== a)) ?? "x");
}

/** The range of a box along a direction. */
function extent(n: THREE.Vector3, box: THREE.Box3): [number, number] {
  const c = box.getCenter(new THREE.Vector3()).dot(n);
  const s = box.getSize(new THREE.Vector3());
  const half = (Math.abs(n.x) * s.x + Math.abs(n.y) * s.y + Math.abs(n.z) * s.z) / 2;
  return [c - half, c + half];
}

/** The plane in the model; what is behind it (at a negative distance) is cut away. */
export function placePlane(p: SectionPlane, box: THREE.Box3): THREE.Plane {
  const n = new THREE.Vector3(...p.normal);
  const [min, max] = extent(n, box);
  const at = min + (max - min) * p.pos;
  // A plane exactly on a face would show it in patches, so cut a hair deeper.
  // At the end of its range a plane should cut nothing.
  const hair = box.getSize(new THREE.Vector3()).length() * 2e-5 * (p.pos === (p.flip ? 0 : 1) ? -1 : 1);
  return p.flip ? new THREE.Plane(n, -at - hair) : new THREE.Plane(n.negate(), at - hair);
}

/** Where a ray gets past all planes: the distance, and the plane it crosses there, if any. */
export function entry(ray: THREE.Ray, planes: THREE.Plane[]): { distance: number; plane: THREE.Plane } | null {
  let first: { distance: number; plane: THREE.Plane } | null = null;
  for (const plane of planes) {
    const along = plane.normal.dot(ray.direction);
    if (along <= 0) continue; // it leaves the model there, or runs along the plane
    const distance = -plane.distanceToPoint(ray.origin) / along;
    if (distance > 0 && distance > (first?.distance ?? 0)) first = { distance, plane };
  }
  return first;
}

/**
 * Whether a mesh's triangles face outwards (1) or inwards (-1); null if it has no
 * inside, being open. Hairline gaps, common between the faces of STEP bodies, are fine.
 */
export function winding(positions: ArrayLike<number>, indices: ArrayLike<number>): 1 | -1 | null {
  // Relative to the middle, for precision far from the origin.
  const box = new THREE.Box3().setFromArray(positions as number[]);
  const mid = box.getCenter(new THREE.Vector3()).toArray();
  const [a, b, c] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  // By the divergence theorem, the integral of position x normal over a closed
  // surface is its volume times the identity matrix. A missing part shows up.
  const m = new Float64Array(9);
  for (let i = 0; i < indices.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      a[k] = positions[indices[i] * 3 + k] - mid[k];
      b[k] = positions[indices[i + 1] * 3 + k] - mid[k];
      c[k] = positions[indices[i + 2] * 3 + k] - mid[k];
    }
    for (let k = 0; k < 3; k++) {
      const [p, q] = [(k + 1) % 3, (k + 2) % 3];
      const area = ((b[p] - a[p]) * (c[q] - a[q]) - (b[q] - a[q]) * (c[p] - a[p])) / 2;
      for (let j = 0; j < 3; j++) m[j * 3 + k] += ((a[j] + b[j] + c[j]) / 3) * area;
    }
  }
  const volume = (m[0] + m[4] + m[8]) / 3;
  const closed = volume !== 0 && m.every((v, i) => Math.abs(v - (i % 4 ? 0 : volume)) <= Math.abs(volume) * 0.01);
  return !closed ? null : volume < 0 ? -1 : 1;
}

/** A closed mesh that adds material (1) or, being a cavity, takes it away (-1). */
export interface Layer {
  mesh: THREE.Mesh;
  /** The above, times its winding. */
  sign: 1 | -1;
}

/** A body that a section fills: its outside first, then its cavities. */
export type Solid = Layer[];

export interface ClosedBody {
  mesh: THREE.Mesh;
  winding: 1 | -1;
  void: boolean;
}

/** Puts each cavity with the solid around it: the smallest one of the same part. */
export function solids(bodies: ClosedBody[]): Solid[] {
  const boxOf = (m: THREE.Mesh) => {
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    return m.geometry.boundingBox!;
  };
  const found = bodies.filter((b) => !b.void).map((b): Solid => [{ mesh: b.mesh, sign: b.winding }]);
  for (const v of bodies) {
    if (!v.void) continue;
    const box = boxOf(v.mesh);
    const size = (s: Solid) => boxOf(s[0].mesh).getSize(new THREE.Vector3()).length();
    const around = found
      .filter(([o]) => o.mesh.matrix.equals(v.mesh.matrix) && boxOf(o.mesh).containsBox(box))
      .sort((a, b) => size(a) - size(b))[0];
    around?.push({ mesh: v.mesh, sign: v.winding === 1 ? -1 : 1 });
  }
  return found;
}

/** Meshes that make up one body: a solid and its cavities, whether closed or not. */
export function bodyUnits(bodies: { mesh: THREE.Mesh; void: boolean }[]): THREE.Mesh[][] {
  const units = solids(bodies.map((b) => ({ ...b, winding: 1 as const }))).map((s) => s.map((l) => l.mesh));
  const used = new Set(units.flat());
  return [...units, ...bodies.filter((b) => !used.has(b.mesh)).map((b) => [b.mesh])];
}

/** Whether the point at `distance` along the raycaster's ray is inside the solid. */
export function isInside(raycaster: THREE.Raycaster, distance: number, solid: Solid): boolean {
  // Going out through a surface further on means having been inside.
  let count = 0;
  const toWorld = new THREE.Matrix3();
  for (const { mesh, sign } of solid) {
    toWorld.getNormalMatrix(mesh.matrixWorld);
    for (const h of raycaster.intersectObject(mesh, false)) {
      if (h.distance <= distance || !h.face) continue;
      count += sign * Math.sign(h.face.normal.clone().applyMatrix3(toWorld).dot(raycaster.ray.direction));
    }
  }
  return count > 0;
}
