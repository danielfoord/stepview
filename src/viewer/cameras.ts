// The two cameras, perspective and orthographic, and moving them.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

export type ViewName = "iso" | "front" | "back" | "top" | "bottom" | "left" | "right";

export interface CameraState {
  position: THREE.Vector3;
  target: THREE.Vector3;
  orthoHeight: number;
  orthoZoom: number;
}

export class Cameras {
  private readonly persp = new THREE.PerspectiveCamera(35, 1, 0.1, 1e6);
  private readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -1e6, 1e6);
  current: THREE.PerspectiveCamera | THREE.OrthographicCamera = this.persp;
  readonly controls: OrbitControls;
  /** Bumped to cancel a running animation. */
  private animation = 0;

  /** Calls `changed` when there is something else to see. */
  constructor(
    private readonly container: HTMLElement,
    canvas: HTMLElement,
    private readonly changed: () => void,
  ) {
    this.persp.up.set(0, 0, 1);
    this.ortho.up.set(0, 0, 1);
    this.current.position.set(1, -1, 1);

    this.controls = new OrbitControls(this.current, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.zoomToCursor = true;
    this.controls.rotateSpeed = 0.9;
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.PAN,
    };
    this.controls.addEventListener("change", () => changed());
  }

  get isOrtho() {
    return this.current === this.ortho;
  }

  /** Where the camera is, to come back to. */
  state(): CameraState {
    return {
      position: this.current.position.clone(),
      target: this.controls.target.clone(),
      orthoHeight: this.ortho.userData.height ?? 2,
      orthoZoom: this.ortho.zoom,
    };
  }

  restore(v: CameraState) {
    this.current.position.copy(v.position);
    this.controls.target.copy(v.target);
    this.ortho.userData.height = v.orthoHeight;
    this.ortho.zoom = v.orthoZoom;
    this.shape();
    this.controls.update();
  }

  /** Takes the other camera as it is. */
  use(ortho: boolean) {
    this.current = ortho ? this.ortho : this.persp;
    this.controls.object = this.current;
  }

  /** Goes over to the other camera, with the model as large as it was. */
  setProjection(ortho: boolean) {
    const from = this.current;
    const to = ortho ? this.ortho : this.persp;
    if (from === to) return;
    to.position.copy(from.position);
    to.quaternion.copy(from.quaternion);
    if (ortho) {
      // Match the apparent size at the target distance.
      const dist = from.position.distanceTo(this.controls.target);
      const h = 2 * dist * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
      this.ortho.userData.height = h;
      this.ortho.zoom = 1;
    } else {
      const h = (this.ortho.userData.height ?? 1) / this.ortho.zoom;
      const dist = h / (2 * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2)));
      const dir = new THREE.Vector3().subVectors(from.position, this.controls.target).normalize();
      to.position.copy(this.controls.target).addScaledVector(dir, dist);
    }
    this.current = to;
    this.controls.object = to;
    this.shape();
    this.controls.update();
  }

  directionOf(view: ViewName): THREE.Vector3 {
    const dirs: Record<ViewName, THREE.Vector3> = {
      iso: new THREE.Vector3(1, -1, 0.8),
      front: new THREE.Vector3(0, -1, 0),
      back: new THREE.Vector3(0, 1, 0),
      top: new THREE.Vector3(0, -1e-4, 1),
      bottom: new THREE.Vector3(0, -1e-4, -1),
      left: new THREE.Vector3(-1, 0, 0),
      right: new THREE.Vector3(1, 0, 0),
    };
    return dirs[view].normalize();
  }

  /** Turns to look from `dir`, keeping the target and the zoom. */
  lookFrom(dir: THREE.Vector3, animate = true) {
    const d = dir.clone();
    // Straight up or down has no "up" direction: lean a hair to the front.
    if (!d.x && !d.y) d.y = -1e-4;
    const target = this.controls.target.clone();
    const dist = this.current.position.distanceTo(target);
    this.moveTo(target, target.clone().addScaledVector(d.normalize(), dist), this.ortho.zoom, animate);
  }

  /** Frames a box, from `direction` or from where the camera is. */
  frame(box: THREE.Box3, direction: THREE.Vector3 | undefined, animate: boolean) {
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 1e-6);
    const dir =
      direction?.clone() ??
      new THREE.Vector3().subVectors(this.current.position, this.controls.target).normalize();
    const fov = THREE.MathUtils.degToRad(this.persp.fov);
    const aspect = this.container.clientWidth / Math.max(1, this.container.clientHeight);
    const fitFov = aspect < 1 ? 2 * Math.atan(Math.tan(fov / 2) * aspect) : fov;
    const dist = (r / Math.sin(fitFov / 2)) * 1.05;

    const endTarget = sphere.center.clone();
    const endPos = endTarget.clone().addScaledVector(dir, dist);
    this.ortho.userData.height = 2 * r * 1.15 * (aspect < 1 ? 1 / aspect : 1);
    this.moveTo(endTarget, endPos, 1, animate);
  }

  stop() {
    this.animation++;
  }

  /** Applies what is left of a drag's damped motion at once. */
  stopGliding() {
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = true;
  }

  private moveTo(endTarget: THREE.Vector3, endPos: THREE.Vector3, endZoom: number, animate: boolean) {
    this.stopGliding(); // or it would turn the camera away from the new view
    const startTarget = this.controls.target.clone();
    const startPos = this.current.position.clone();
    const startZoom = this.ortho.zoom;

    const apply = (k: number) => {
      const e = k < 1 ? 1 - Math.pow(1 - k, 3) : 1;
      this.controls.target.lerpVectors(startTarget, endTarget, e);
      // Interpolate the offset direction on the sphere for nicer motion.
      const s0 = startPos.clone().sub(startTarget);
      const s1 = endPos.clone().sub(endTarget);
      const len = THREE.MathUtils.lerp(s0.length(), s1.length(), e);
      const d = s0.normalize().lerp(s1.normalize(), e).normalize();
      this.current.position.copy(this.controls.target).addScaledVector(d, len);
      this.ortho.zoom = THREE.MathUtils.lerp(startZoom, endZoom, e);
      this.shape();
      this.controls.update();
    };

    const token = ++this.animation;
    if (!animate || startPos.distanceTo(endPos) < 1e-9) return apply(1);
    const t0 = performance.now();
    const step = () => {
      if (token !== this.animation) return;
      const k = Math.min(1, (performance.now() - t0) / 380);
      apply(k);
      if (k < 1) requestAnimationFrame(step);
    };
    step();
  }

  /** A point's position in the viewport, in CSS pixels; null if behind the camera. */
  toScreen(p: THREE.Vector3): THREE.Vector2 | null {
    if (this.current === this.persp && p.clone().applyMatrix4(this.current.matrixWorldInverse).z >= 0) return null;
    const ndc = p.clone().project(this.current);
    const { clientWidth: w, clientHeight: h } = this.container;
    return new THREE.Vector2(((ndc.x + 1) / 2) * w, ((1 - ndc.y) / 2) * h);
  }

  /** Fits the pictures to the viewport and the zoom. */
  shape() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    const aspect = w / h;
    this.persp.aspect = aspect;
    this.persp.updateProjectionMatrix();
    const oh = this.ortho.userData.height ?? 2;
    this.ortho.left = (-oh * aspect) / 2;
    this.ortho.right = (oh * aspect) / 2;
    this.ortho.top = oh / 2;
    this.ortho.bottom = -oh / 2;
    this.ortho.updateProjectionMatrix();
    this.changed();
  }

  /** Units of the model from top to bottom of the viewport; null in perspective. */
  get orthoHeight(): number | null {
    return this.isOrtho ? (this.ortho.userData.height ?? 2) / this.ortho.zoom : null;
  }

  get zoom() {
    return this.ortho.zoom;
  }

  set zoom(zoom: number) {
    this.ortho.zoom = zoom;
    this.ortho.updateProjectionMatrix();
  }

  setOrthoHeight(height: number) {
    this.zoom = (this.ortho.userData.height ?? 2) / height;
  }

  /** Units of the model from top to bottom of the viewport, in perspective at the target. */
  get height(): number {
    return (
      this.orthoHeight ??
      2 * this.current.position.distanceTo(this.controls.target) * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2))
    );
  }

  /** How far the shown meshes reach from the middle of an orthographic view, in units. */
  reach(meshes: THREE.Mesh[]): { x: number; y: number } {
    const inverse = this.current.matrixWorld.clone().invert();
    const out = { x: 0, y: 0 };
    for (const mesh of meshes) {
      const box = mesh.visible && mesh.geometry.boundingBox;
      if (!box) continue;
      const toView = inverse.clone().multiply(mesh.matrixWorld);
      for (let i = 0; i < 8; i++) {
        const p = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(toView);
        out.x = Math.max(out.x, Math.abs(p.x));
        out.y = Math.max(out.y, Math.abs(p.y));
      }
    }
    return out;
  }

  /** Keeps the depth range tight around a model of radius `r`, for precision. Returns how far the target is. */
  setDepth(r: number): number {
    const dist = this.current.position.distanceTo(this.controls.target);
    if (this.current === this.persp) {
      this.persp.near = Math.max(dist / 2000, r / 1e5);
      this.persp.far = dist + r * 50;
      this.persp.updateProjectionMatrix();
    } else {
      this.ortho.near = -(dist + r * 50);
      this.ortho.far = dist + r * 50;
      this.ortho.updateProjectionMatrix();
    }
    return dist;
  }
}
