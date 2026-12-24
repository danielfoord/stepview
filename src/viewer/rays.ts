// What is under the pointer, and what hides what.

import * as THREE from "three";
import { facePlane, type SectionPlane } from "../section";
import type { Cameras } from "./cameras";
import type { Cut } from "./cut";
import type { ModelScene } from "./scene";

/** A spot on the model. */
export interface Hit extends THREE.Intersection {
  /** The section plane, if it is on a cut surface. There is no triangle then. */
  cap?: THREE.Plane;
}

export class Rays {
  private readonly raycaster = new THREE.Raycaster();

  constructor(
    private readonly cameras: Cameras,
    private readonly cut: Cut,
  ) {}

  /** The nearest visible surface at a point of the view (from -1 to 1), which can be a cut one. */
  hit(at: THREE.Vector2, scene: ModelScene): Hit | null {
    this.raycaster.setFromCamera(at, this.cameras.current);
    const filled = this.cut.hit(this.raycaster, scene);
    if (filled) {
      const point = this.raycaster.ray.at(filled.distance, new THREE.Vector3());
      return { distance: filled.distance, point, object: filled.solid[0].mesh, cap: filled.plane };
    }
    const candidates = scene.meshes.filter((m) => m.visible);
    const hits = this.raycaster.intersectObjects(candidates, false);
    return hits.find((h) => !this.cut.removes(h.point)) ?? null;
  }

  /** The section plane along the face at a point of the view. */
  face(at: THREE.Vector2, scene: ModelScene): SectionPlane | null {
    const hit = this.hit(at, scene);
    if (!hit) return null;
    const normal = hit.cap
      ? hit.cap.normal.clone()
      : hit.face!.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld));
    // Towards the viewer, also if the mesh is inside out.
    if (normal.dot(this.raycaster.ray.direction) > 0) normal.negate();
    return facePlane(hit.point, normal, scene.shownBox);
  }

  /** Whether `mesh` itself, or its cut surface, hides a point (within `tol`) from the camera. */
  isHidden(p: THREE.Vector3, mesh: THREE.Mesh, tol: number, scene: ModelScene): boolean {
    const ndc = p.clone().project(this.cameras.current);
    this.raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), this.cameras.current);
    const { origin, direction } = this.raycaster.ray;
    const depth = p.clone().sub(origin).dot(direction);
    const filled = this.cut.hit(this.raycaster, scene, mesh);
    if (filled && filled.distance < depth - tol) return true;
    return this.raycaster
      .intersectObject(mesh, false)
      .some((h) => h.distance < depth - tol && !this.cut.removes(h.point));
  }
}
