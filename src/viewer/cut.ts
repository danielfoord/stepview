// The section: what its planes cut away, and filling the solids they cut.

import * as THREE from "three";
import { type CapLook, Caps } from "../caps";
import { axisPlane, entry, isInside, placePlane, type SectionPlane, type Solid } from "../section";
import { type Looks, SELECT_COLOR } from "./looks";
import type { DisplaySettings, ModelScene } from "./scene";

export class Cut {
  section: DisplaySettings["section"] = { on: false, planes: [axisPlane("x")] };
  /** The section planes in the model; none if it is off. */
  planes: THREE.Plane[] = [];
  /** Whether the filling has to be made again. */
  changed = true;
  private readonly caps = new Caps();

  constructor(private readonly looks: Looks) {}

  /** Cuts away everything behind any of the planes, which go by the size of the model. */
  set(on: boolean, planes: readonly SectionPlane[], box: THREE.Box3) {
    this.section = { on, planes: [...planes] };
    this.planes = on && !box.isEmpty() ? planes.map((p) => placePlane(p, box)) : [];
  }

  /** Whether the section removes a point. */
  removes(p: THREE.Vector3): boolean {
    return this.planes.some((c) => c.distanceToPoint(p) < 0);
  }

  /** Whether cut solids are filled: not where one can see through them. */
  private get filled() {
    return this.planes.length > 0 && (this.looks.mode === "shaded" || this.looks.mode === "shaded-edges");
  }

  /** Whether a cut solid is filled; see-through ones are not, as in X-ray. */
  private isFilled(scene: ModelScene, solid: Solid) {
    const { mesh } = solid[0];
    return mesh.visible && scene.appearanceOf(mesh).opacity === 1;
  }

  /** Where a ray meets a filled surface, of the scene or of one mesh. */
  hit(raycaster: THREE.Raycaster, scene: ModelScene, mesh?: THREE.Mesh) {
    const e = this.filled ? entry(raycaster.ray, this.planes) : null;
    const solid = e && scene.solids.find((s) => (!mesh || s.some((l) => l.mesh === mesh)) && this.isFilled(scene, s) && isInside(raycaster, e.distance, s));
    return solid ? { ...e, solid } : null;
  }

  /** Fills the cut solids. `height` is that of the view, in units of the model per pixel. */
  draw(renderer: THREE.WebGLRenderer, camera: THREE.Camera, scene: ModelScene, height: number) {
    if (!this.filled) return;
    if (this.changed) this.update(scene);
    this.caps.draw(renderer, camera, this.planes, height);
  }

  private update(scene: ModelScene) {
    this.changed = false;
    const caps: CapLook[] = [];
    scene.solids.forEach((solid, hatch) => {
      if (!this.isFilled(scene, solid)) return;
      const { mesh } = solid[0];
      const base = scene.base.get(mesh)!;
      const lit = this.looks.isLit(scene, mesh);
      const plain = base.userData.plain && !lit;
      const color = plain ? new THREE.Color(this.looks.colors.cut) : ((base.vertexColors && scene.capColors.get(mesh)) || base.color).clone();
      if (lit) color.lerp(SELECT_COLOR, 0.6);
      caps.push({ solid, color, hatch });
    });
    this.caps.set(caps);
  }
}
