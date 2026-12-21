import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { DecodedModel, TreeData } from "./model";

/** A node of the product tree as shown in the UI. Leaves own meshes. */
export interface SceneNode {
  id: number;
  name: string;
  parent: SceneNode | null;
  children: SceneNode[];
  meshes: THREE.Mesh[];
  visible: boolean;
}

export interface MeshInfo {
  node: SceneNode;
  shell: number;
  triangles: number;
  faces: number;
  failedFaces: number;
}

export type DisplayMode = "shaded-edges" | "shaded" | "edges" | "xray";
export type ViewName = "iso" | "front" | "back" | "top" | "bottom" | "left" | "right";
export type Axis = "x" | "y" | "z";

const DEFAULT_COLOR = new THREE.Color(0.72, 0.74, 0.78);
const SELECT_COLOR = new THREE.Color("#ffb020");
const EDGE_COLOR = new THREE.Color("#10141b");

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  private persp: THREE.PerspectiveCamera;
  private ortho: THREE.OrthographicCamera;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  readonly controls: OrbitControls;

  private modelRoot = new THREE.Group();
  private grid: THREE.GridHelper | null = null;
  private materials = new Map<string, THREE.MeshStandardMaterial>();
  private highlight = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  private edgeMaterial: THREE.LineBasicMaterial;
  private geometries: THREE.BufferGeometry[] = [];
  private meshes: THREE.Mesh[] = [];
  private selected = new Set<THREE.Mesh>();
  private raycaster = new THREE.Raycaster();
  private modelBox = new THREE.Box3();
  private clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  private clipping = false;
  private needsRender = true;
  private headlight = new THREE.DirectionalLight(0xffffff, 1.6);

  // Axis triad overlay
  private triadScene = new THREE.Scene();
  private triadCamera = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 10);
  private triad = new THREE.Group();

  mode: DisplayMode = "shaded-edges";
  showGrid = true;
  onSelect: (node: SceneNode | null, mesh: THREE.Mesh | null) => void = () => {};

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.localClippingEnabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.autoClear = false;
    container.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;

    // CAD convention: Z is up.
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    this.persp = new THREE.PerspectiveCamera(35, 1, 0.1, 1e6);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -1e6, 1e6);
    this.persp.up.set(0, 0, 1);
    this.ortho.up.set(0, 0, 1);
    this.camera = this.persp;
    this.camera.position.set(1, -1, 1);

    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x30343c, 0.9));
    this.scene.add(this.headlight);
    this.scene.add(this.headlight.target);
    this.scene.add(this.modelRoot);

    this.edgeMaterial = new THREE.LineBasicMaterial({
      color: EDGE_COLOR,
      transparent: true,
      opacity: 0.75,
    });

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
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
    this.controls.addEventListener("change", () => this.requestRender());

    this.buildTriad();
    this.attachPicking();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  // ------------------------------------------------------------------ model

  /** Replaces the scene contents; returns the root of the product tree. */
  load(model: DecodedModel): SceneNode {
    this.clear();
    const shellGeo = model.shells.map((s) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(s.positions, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(s.normals, 3));
      if (s.colors) g.setAttribute("color", new THREE.BufferAttribute(s.colors, 3, true));
      g.setIndex(new THREE.BufferAttribute(s.indices, 1));
      g.computeBoundingSphere();
      g.computeBoundingBox();
      this.geometries.push(g);
      let edges: THREE.BufferGeometry | null = null;
      if (s.edges.length) {
        edges = new THREE.BufferGeometry();
        edges.setAttribute("position", new THREE.BufferAttribute(s.edges, 3));
        this.geometries.push(edges);
      }
      return { g, edges, header: s.header, triangles: s.indices.length / 3 };
    });

    let nextId = 0;
    const build = (t: TreeData, parent: SceneNode | null): SceneNode => {
      const node: SceneNode = { id: nextId++, name: t.name, parent, children: [], meshes: [], visible: true };
      const makeMesh = (inst: TreeData["instances"][number], owner: SceneNode) => {
        const sg = shellGeo[inst.shell];
        if (!sg) return;
        const mat = this.material(sg.header.color, !!model.shells[inst.shell].colors);
        const mesh = new THREE.Mesh(sg.g, mat);
        mesh.matrixAutoUpdate = false;
        mesh.matrix.fromArray(inst.matrix);
        if (sg.edges) {
          const lines = new THREE.LineSegments(sg.edges, this.edgeMaterial);
          lines.raycast = () => {};
          lines.name = "edges";
          mesh.add(lines);
        }
        const info: MeshInfo = {
          node: owner,
          shell: inst.shell,
          triangles: sg.triangles,
          faces: sg.header.faces,
          failedFaces: sg.header.failedFaces,
        };
        mesh.userData = info;
        this.modelRoot.add(mesh);
        this.meshes.push(mesh);
        owner.meshes.push(mesh);
      };

      const collapse = t.children.length === 0 && t.instances.length === 1;
      if (collapse) {
        makeMesh(t.instances[0], node);
      } else {
        for (const inst of t.instances) {
          const leaf: SceneNode = { id: nextId++, name: inst.name, parent: node, children: [], meshes: [], visible: true };
          node.children.push(leaf);
          makeMesh(inst, leaf);
        }
      }
      for (const c of t.children) node.children.push(build(c, node));
      return node;
    };
    const root = build(model.header.tree, null);

    this.modelRoot.updateMatrixWorld(true);
    // Union of per-mesh boxes, skipping any that aren't finite, so one bad
    // body can't turn the camera maths into NaN.
    this.modelBox.makeEmpty();
    for (const m of this.meshes) {
      const b = m.geometry.boundingBox?.clone().applyMatrix4(m.matrixWorld);
      if (b && !b.isEmpty() && [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].every(Number.isFinite)) {
        this.modelBox.union(b);
      }
    }
    this.applyMode();
    this.updateGrid();
    this.setClip(this.clipping, this.clipAxis, this.clipFlip, this.clipPos);
    this.setView("iso", false);
    this.requestRender();
    return root;
  }

  clear() {
    for (const m of this.meshes) m.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials.values()) m.dispose();
    for (const m of this.highlight.values()) m.dispose();
    this.meshes = [];
    this.geometries = [];
    this.materials.clear();
    this.highlight.clear();
    this.selected.clear();
    this.modelBox.makeEmpty();
    this.requestRender();
  }

  get hasModel() {
    return this.meshes.length > 0;
  }

  get box() {
    return this.modelBox.clone();
  }

  private material(color: [number, number, number] | null, vertexColors: boolean) {
    const c = color ? new THREE.Color().setRGB(color[0], color[1], color[2], THREE.SRGBColorSpace) : DEFAULT_COLOR;
    const key = `${c.getHexString()}|${vertexColors}`;
    let m = this.materials.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({
        color: vertexColors ? 0xffffff : c,
        vertexColors,
        metalness: 0.15,
        roughness: 0.5,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      this.materials.set(key, m);
    }
    return m;
  }

  private highlightOf(base: THREE.Material) {
    let h = this.highlight.get(base);
    if (!h) {
      h = (base as THREE.MeshStandardMaterial).clone();
      h.emissive = SELECT_COLOR.clone();
      h.emissiveIntensity = 0.45;
      h.color = h.vertexColors ? new THREE.Color(0xffffff) : h.color.clone().lerp(SELECT_COLOR, 0.35);
      this.highlight.set(base, h);
    }
    return h;
  }

  // -------------------------------------------------------------- display

  setMode(mode: DisplayMode) {
    this.mode = mode;
    this.applyMode();
  }

  private allMaterials() {
    return [...this.materials.values(), ...this.highlight.values()];
  }

  private applyMode() {
    const xray = this.mode === "xray";
    const surfaces = this.mode !== "edges";
    const edges = this.mode !== "shaded";
    for (const m of this.allMaterials()) {
      m.transparent = xray;
      m.opacity = xray ? 0.22 : 1;
      m.depthWrite = !xray;
      m.needsUpdate = true;
    }
    this.edgeMaterial.opacity = xray ? 0.45 : this.mode === "edges" ? 0.95 : 0.75;
    this.edgeMaterial.color.set(this.mode === "edges" ? "#c9d4e6" : EDGE_COLOR);
    for (const mesh of this.meshes) {
      (mesh.material as THREE.Material).visible = true;
      mesh.material = this.selected.has(mesh)
        ? this.highlightOf(this.baseOf(mesh))
        : this.baseOf(mesh);
      (mesh.material as THREE.Material).colorWrite = surfaces;
      (mesh.material as THREE.Material).depthWrite = surfaces && !xray;
      const lines = mesh.getObjectByName("edges");
      if (lines) lines.visible = edges;
    }
    this.requestRender();
  }

  private baseOf(mesh: THREE.Mesh): THREE.MeshStandardMaterial {
    const m = mesh.material as THREE.MeshStandardMaterial;
    for (const [base, h] of this.highlight) if (h === m) return base as THREE.MeshStandardMaterial;
    return m;
  }

  setGrid(on: boolean) {
    this.showGrid = on;
    this.updateGrid();
  }

  private updateGrid() {
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
      (this.grid.material as THREE.Material).dispose();
      this.grid = null;
    }
    if (!this.showGrid || this.modelBox.isEmpty()) return this.requestRender();
    const size = this.modelBox.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.y) * 3 || 1;
    const step = Math.pow(10, Math.floor(Math.log10(span / 10)));
    const extent = Math.ceil(span / step / 2) * 2 * step;
    const divisions = Math.round(extent / step);
    const grid = new THREE.GridHelper(extent, divisions, 0x56627a, 0x343b49);
    grid.rotation.x = Math.PI / 2; // XZ -> XY plane
    const c = this.modelBox.getCenter(new THREE.Vector3());
    grid.position.set(
      Math.round(c.x / step) * step,
      Math.round(c.y / step) * step,
      this.modelBox.min.z - size.z * 0.002,
    );
    const mat = grid.material as THREE.LineBasicMaterial;
    mat.transparent = true;
    mat.opacity = 0.55;
    mat.depthWrite = false;
    this.grid = grid;
    this.scene.add(grid);
    this.requestRender();
  }

  // -------------------------------------------------------------- section

  clipAxis: Axis = "x";
  clipFlip = false;
  clipPos = 0.5;

  /** Section plane along an axis; `t` in 0..1 across the model box. */
  setClip(on: boolean, axis: Axis = this.clipAxis, flip = this.clipFlip, t = this.clipPos) {
    this.clipping = on;
    this.clipAxis = axis;
    this.clipFlip = flip;
    this.clipPos = t;
    const planes = on && !this.modelBox.isEmpty() ? [this.clipPlane] : [];
    if (planes.length) {
      const i = { x: 0, y: 1, z: 2 }[axis];
      const n = new THREE.Vector3();
      n.setComponent(i, flip ? 1 : -1);
      const min = this.modelBox.min.getComponent(i);
      const max = this.modelBox.max.getComponent(i);
      const at = min + (max - min) * t;
      // Plane keeps points where n·p + d >= 0.
      this.clipPlane.set(n, flip ? -at : at);
    }
    for (const m of [...this.allMaterials(), this.edgeMaterial]) {
      m.clippingPlanes = planes;
      m.needsUpdate = true;
    }
    this.requestRender();
  }

  // --------------------------------------------------------------- camera

  setProjection(ortho: boolean) {
    const from = this.camera;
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
    this.camera = to;
    this.controls.object = to;
    this.resize();
    this.controls.update();
  }

  get isOrtho() {
    return this.camera === this.ortho;
  }

  setView(view: ViewName, animate = true) {
    const dirs: Record<ViewName, THREE.Vector3> = {
      iso: new THREE.Vector3(1, -1, 0.8),
      front: new THREE.Vector3(0, -1, 0),
      back: new THREE.Vector3(0, 1, 0),
      top: new THREE.Vector3(0, -1e-4, 1),
      bottom: new THREE.Vector3(0, -1e-4, -1),
      left: new THREE.Vector3(-1, 0, 0),
      right: new THREE.Vector3(1, 0, 0),
    };
    this.fit(dirs[view].normalize(), animate);
  }

  /** Frames the given meshes (default: everything visible). */
  fit(direction?: THREE.Vector3, animate = true, meshes?: THREE.Mesh[]) {
    const box = new THREE.Box3();
    for (const m of meshes ?? this.meshes) {
      if (!m.visible) continue;
      const g = m.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      box.union(g.boundingBox!.clone().applyMatrix4(m.matrixWorld));
    }
    if (box.isEmpty()) box.copy(this.modelBox);
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 1e-6);
    const dir =
      direction?.clone() ??
      new THREE.Vector3().subVectors(this.camera.position, this.controls.target).normalize();
    const fov = THREE.MathUtils.degToRad(this.persp.fov);
    const aspect = this.container.clientWidth / Math.max(1, this.container.clientHeight);
    const fitFov = aspect < 1 ? 2 * Math.atan(Math.tan(fov / 2) * aspect) : fov;
    const dist = (r / Math.sin(fitFov / 2)) * 1.05;

    const endTarget = sphere.center.clone();
    const endPos = endTarget.clone().addScaledVector(dir, dist);
    this.ortho.userData.height = 2 * r * 1.15 * (aspect < 1 ? 1 / aspect : 1);
    const startTarget = this.controls.target.clone();
    const startPos = this.camera.position.clone();
    const startZoom = this.ortho.zoom;

    const apply = (k: number) => {
      const e = k < 1 ? 1 - Math.pow(1 - k, 3) : 1;
      this.controls.target.lerpVectors(startTarget, endTarget, e);
      // Interpolate the offset direction on the sphere for nicer motion.
      const s0 = startPos.clone().sub(startTarget);
      const s1 = endPos.clone().sub(endTarget);
      const len = THREE.MathUtils.lerp(s0.length(), s1.length(), e);
      const d = s0.normalize().lerp(s1.normalize(), e).normalize();
      this.camera.position.copy(this.controls.target).addScaledVector(d, len);
      this.ortho.zoom = THREE.MathUtils.lerp(startZoom, 1, e);
      this.resize();
      this.controls.update();
    };

    if (!animate || startPos.distanceTo(endPos) < 1e-9) return apply(1);
    const t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / 380);
      apply(k);
      if (k < 1) requestAnimationFrame(step);
    };
    step();
  }

  // ----------------------------------------------------------- visibility

  setNodeVisible(node: SceneNode, visible: boolean) {
    const walk = (n: SceneNode) => {
      n.visible = visible;
      for (const m of n.meshes) m.visible = visible;
      n.children.forEach(walk);
    };
    walk(node);
    // A parent is visible if any child is.
    for (let p = node.parent; p; p = p.parent) {
      p.visible = p.children.some((c) => c.visible) || p.meshes.some((m) => m.visible);
    }
    this.requestRender();
  }

  showAll(root: SceneNode) {
    this.setNodeVisible(root, true);
  }

  // ------------------------------------------------------------ selection

  select(node: SceneNode | null, mesh: THREE.Mesh | null = null) {
    for (const m of this.selected) m.material = this.baseOf(m);
    this.selected.clear();
    const add = (m: THREE.Mesh) => {
      this.selected.add(m);
      m.material = this.highlightOf(this.baseOf(m));
    };
    if (mesh) add(mesh);
    else if (node) collectMeshes(node).forEach(add);
    this.applyMode();
    this.onSelect(node, mesh);
  }

  get selection() {
    return [...this.selected];
  }

  private attachPicking() {
    const el = this.renderer.domElement;
    let down: { x: number; y: number } | null = null;
    el.addEventListener("pointerdown", (e) => {
      down = { x: e.clientX, y: e.clientY };
    });
    el.addEventListener("pointerup", (e) => {
      if (!down || e.button !== 0) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved > 4) return;
      const hit = this.pick(e.clientX, e.clientY);
      if (hit) this.select((hit.userData as MeshInfo).node, hit);
      else this.select(null);
    });
    el.addEventListener("dblclick", (e) => {
      const hit = this.pick(e.clientX, e.clientY);
      if (hit) this.fit(undefined, true, [hit]);
    });
  }

  private pick(x: number, y: number): THREE.Mesh | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const candidates = this.meshes.filter((m) => m.visible);
    const hits = this.raycaster.intersectObjects(candidates, false);
    for (const h of hits) {
      if (this.clipping && this.clipPlane.distanceToPoint(h.point) < 0) continue;
      return h.object as THREE.Mesh;
    }
    return null;
  }

  // ------------------------------------------------------------ rendering

  requestRender() {
    this.needsRender = true;
  }

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    this.persp.aspect = aspect;
    this.persp.updateProjectionMatrix();
    const oh = this.ortho.userData.height ?? 2;
    this.ortho.left = (-oh * aspect) / 2;
    this.ortho.right = (oh * aspect) / 2;
    this.ortho.top = oh / 2;
    this.ortho.bottom = -oh / 2;
    this.ortho.updateProjectionMatrix();
    this.requestRender();
  }

  private tick() {
    this.controls.update();
    if (!this.needsRender) return;
    this.needsRender = false;

    // Keep the depth range tight around the model for precision.
    const r = this.modelBox.isEmpty() ? 1 : this.modelBox.getBoundingSphere(new THREE.Sphere()).radius;
    const dist = this.camera.position.distanceTo(this.controls.target);
    if (this.camera === this.persp) {
      this.persp.near = Math.max(dist / 2000, r / 1e5);
      this.persp.far = dist + r * 50;
      this.persp.updateProjectionMatrix();
    } else {
      this.ortho.near = -(dist + r * 50);
      this.ortho.far = dist + r * 50;
      this.ortho.updateProjectionMatrix();
    }

    // Headlight from just above-left of the eye.
    const offset = new THREE.Vector3(-0.3, 0.4, 0).applyQuaternion(this.camera.quaternion);
    this.headlight.position.copy(this.camera.position).add(offset.multiplyScalar(dist));
    this.headlight.target.position.copy(this.controls.target);

    const { renderer } = this;
    // Viewport/scissor take CSS pixels (the renderer applies the pixel ratio).
    const size = renderer.getSize(new THREE.Vector2());
    const w = size.x;
    const h = size.y;
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, h);
    renderer.clear();
    renderer.render(this.scene, this.camera);

    // Axis triad in the bottom-left corner.
    const s = 128;
    this.triad.quaternion.copy(this.camera.quaternion).invert();
    renderer.clearDepth();
    renderer.setScissorTest(true);
    renderer.setScissor(0, 0, s, s);
    renderer.setViewport(0, 0, s, s);
    renderer.render(this.triadScene, this.triadCamera);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, h);
  }

  private buildTriad() {
    const axes: [THREE.Vector3, string, string][] = [
      [new THREE.Vector3(1, 0, 0), "#ef5350", "X"],
      [new THREE.Vector3(0, 1, 0), "#66bb6a", "Y"],
      [new THREE.Vector3(0, 0, 1), "#42a5f5", "Z"],
    ];
    for (const [dir, color, label] of axes) {
      const mat = new THREE.MeshBasicMaterial({ color, toneMapped: false });
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.9, 12), mat);
      shaft.position.copy(dir.clone().multiplyScalar(0.45));
      shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.25, 16), mat);
      tip.position.copy(dir.clone().multiplyScalar(1.0));
      tip.quaternion.copy(shaft.quaternion);
      this.triad.add(shaft, tip);

      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = color;
      ctx.font = "bold 44px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, 32, 34);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, toneMapped: false, depthTest: false }));
      sprite.position.copy(dir.clone().multiplyScalar(1.35));
      sprite.scale.setScalar(0.45);
      this.triad.add(sprite);
    }
    this.triad.add(new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 12), new THREE.MeshBasicMaterial({ color: 0xcfd6e2 })));
    this.triadScene.add(this.triad);
    this.triadCamera.position.set(0, 0, 5);
    this.triadCamera.up.set(0, 1, 0);
    this.triadCamera.lookAt(0, 0, 0);
  }
}

export function collectMeshes(node: SceneNode, out: THREE.Mesh[] = []): THREE.Mesh[] {
  out.push(...node.meshes);
  node.children.forEach((c) => collectMeshes(c, out));
  return out;
}
