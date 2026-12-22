// Fills the cut surfaces of a section, using the stencil buffer.
//
// For each plane, the surfaces left behind it are counted per pixel: +1 for one
// seen from inside and -1 for one seen from outside. Where the sum is positive
// the line of sight crosses the plane inside a solid, so the plane is drawn there.

import * as THREE from "three";
import type { Solid } from "./section";

/** Solids with the same look, which are drawn together. */
interface Batch {
  color: THREE.Color;
  hatch: number;
  /** Meshes facing outwards, or cavities facing inwards; and the reverse. */
  sides: [THREE.Scene, THREE.Scene];
}

export interface CapLook {
  solid: Solid;
  color: THREE.Color;
  /** Any number; neighbours should differ. */
  hatch: number;
}

/** Hatch directions, in degrees. */
const ANGLES = [45, -45, 20, -20];
/** Stencil value for a sum of 0, leaving room on both sides. */
const ZERO = 128;

export class Caps {
  private batches: Batch[] = [];
  private back = [counter(THREE.BackSide, true), counter(THREE.BackSide, false)];
  private front = [counter(THREE.FrontSide, false), counter(THREE.FrontSide, true)];
  private capScene = new THREE.Scene();
  private cap = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), capMaterial());

  constructor() {
    this.cap.frustumCulled = false;
    this.capScene.add(this.cap);
  }

  /** Sets what to fill. */
  set(looks: CapLook[]) {
    this.batches = [];
    const byLook = new Map<string, Batch>();
    for (const { solid, color, hatch } of looks) {
      const angle = hatch % ANGLES.length;
      const key = `${color.getHexString()}|${angle}`;
      let batch = byLook.get(key);
      if (!batch) {
        batch = { color, hatch: angle, sides: [new THREE.Scene(), new THREE.Scene()] };
        byLook.set(key, batch);
        this.batches.push(batch);
      }
      for (const { mesh, sign } of solid) {
        // Stands in for the mesh, which can only be in one scene.
        const copy = new THREE.Mesh(mesh.geometry);
        copy.matrixAutoUpdate = false;
        copy.matrix.copy(mesh.matrix);
        copy.updateMatrixWorld(true);
        copy.userData.box = mesh.geometry.boundingBox!.clone().applyMatrix4(copy.matrixWorld);
        batch.sides[sign === 1 ? 0 : 1].add(copy);
      }
    }
  }

  /**
   * Draws the caps, before the model so that its lines and the grid blend over
   * them. `pixel` is the size of a CSS pixel in the model.
   */
  draw(renderer: THREE.WebGLRenderer, camera: THREE.Camera, planes: THREE.Plane[], pixel: number) {
    if (!this.batches.length) return;
    const stencil = renderer.state.buffers.stencil;
    const eye = camera.position;
    const look = camera.getWorldDirection(new THREE.Vector3());
    const { uniforms } = this.cap.material;
    uniforms.spacing.value = 2 ** Math.ceil(Math.log2(pixel * 7));
    uniforms.ratio.value = renderer.getPixelRatio();
    stencil.setClear(ZERO);
    for (const plane of planes) {
      // From behind, the solid itself hides its cap.
      const facing = (camera as THREE.OrthographicCamera).isOrthographicCamera
        ? plane.normal.dot(look) > 0
        : plane.distanceToPoint(eye) < 0;
      if (!facing) continue;
      for (const m of [...this.back, ...this.front]) m.clippingPlanes = [plane];
      this.cap.material.clippingPlanes = planes.filter((p) => p !== plane);
      for (const batch of this.batches) {
        const cut = new THREE.Box3();
        for (const side of batch.sides) {
          for (const o of side.children) {
            o.visible = plane.intersectsBox(o.userData.box);
            if (o.visible) cut.union(o.userData.box);
          }
        }
        if (cut.isEmpty()) continue;
        renderer.clear(false, false, true);
        batch.sides.forEach((side, i) => {
          if (!side.children.some((o) => o.visible)) return;
          for (const m of [this.back[i], this.front[i]]) {
            side.overrideMaterial = m;
            renderer.render(side, camera);
          }
        });
        this.place(plane, cut);
        uniforms.color.value.copy(batch.color);
        uniforms.angle.value = THREE.MathUtils.degToRad(ANGLES[batch.hatch]);
        renderer.render(this.capScene, camera);
      }
    }
    stencil.setClear(0);
  }

  /** Lays the cap on a plane, large enough for what is cut. */
  private place(plane: THREE.Plane, cut: THREE.Box3) {
    const { center, radius } = cut.getBoundingSphere(new THREE.Sphere());
    this.cap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), plane.normal);
    plane.projectPoint(center, this.cap.position);
    this.cap.scale.setScalar(radius * 1.01);
    const { u, v } = this.cap.material.uniforms;
    u.value.set(1, 0, 0).applyQuaternion(this.cap.quaternion);
    v.value.set(0, 1, 0).applyQuaternion(this.cap.quaternion);
  }
}

function counter(side: THREE.Side, up: boolean) {
  const op = up ? THREE.IncrementWrapStencilOp : THREE.DecrementWrapStencilOp;
  return new THREE.MeshBasicMaterial({
    side,
    colorWrite: false,
    depthWrite: false,
    depthTest: false,
    stencilWrite: true,
    stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: op,
    stencilZFail: op,
    stencilZPass: op,
  });
}

function capMaterial() {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    clipping: true,
    stencilWrite: true,
    stencilRef: ZERO,
    stencilFunc: THREE.LessStencilFunc,
    uniforms: {
      color: { value: new THREE.Color() },
      angle: { value: 0 },
      spacing: { value: 1 },
      ratio: { value: 1 },
      u: { value: new THREE.Vector3() },
      v: { value: new THREE.Vector3() },
    },
    vertexShader: /* glsl */ `
      #include <clipping_planes_pars_vertex>
      uniform vec3 u;
      uniform vec3 v;
      varying vec2 at;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        at = vec2(dot(world.xyz, u), dot(world.xyz, v));
        vec4 mvPosition = viewMatrix * world;
        #include <clipping_planes_vertex>
        gl_Position = projectionMatrix * mvPosition;
      }`,
    fragmentShader: /* glsl */ `
      #include <clipping_planes_pars_fragment>
      uniform vec3 color;
      uniform float angle;
      uniform float spacing;
      uniform float ratio;
      varying vec2 at;
      void main() {
        #include <clipping_planes_fragment>
        float p = dot(at, vec2(sin(angle), cos(angle)));
        float size = length(vec2(dFdx(p), dFdy(p)));
        // Distance to the nearest line, in pixels.
        float d = abs(fract(p / spacing) - 0.5) * spacing / size;
        float line = 1.0 - smoothstep(0.5 * ratio - 0.5, 0.5 * ratio + 0.5, d);
        // Too dense to tell apart when seen at a sharp angle.
        line *= 1.0 - smoothstep(0.2, 0.5, size / spacing);
        float light = dot(color, vec3(0.2126, 0.7152, 0.0722));
        vec3 ink = light > 0.1 ? color * 0.35 : mix(color, vec3(1.0), 0.35);
        gl_FragColor = vec4(mix(color, ink, line), 1.0);
        #include <colorspace_fragment>
      }`,
  });
}
