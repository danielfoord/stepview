// The 3D view: shows one scene at a time, and holds together what is in src/viewer/.

import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { Appearance } from "./appearance";
import type { Explosion } from "./explode";
import type { DecodedModel } from "./model";
import type { SectionPlane } from "./section";
import type { ViewColors } from "./theme";
import { ViewCube } from "./view-cube";
import { explode, explodeChoices } from "./viewer/apart";
import { buildScene } from "./viewer/build";
import { Cameras, type ViewName } from "./viewer/cameras";
import { Cut } from "./viewer/cut";
import { gridUnder } from "./viewer/grid";
import { Looks } from "./viewer/looks";
import { listen } from "./viewer/pointer";
import { type Hit, Rays } from "./viewer/rays";
import { collectMeshes, type DisplayMode, type DisplaySettings, ModelScene, nodeOf, type SceneNode, type ViewState } from "./viewer/scene";

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  private readonly cameras: Cameras;
  private readonly looks: Looks;
  private readonly cut: Cut;
  private readonly rays: Rays;
  private cube: ViewCube;
  private grid: THREE.GridHelper | null = null;
  private headlight = new THREE.DirectionalLight(0xffffff, 1.6);

  /** Shown when no model is: empty, never disposed. */
  private readonly none = new ModelScene();
  private active = this.none;
  private onPickFace: ((plane: SectionPlane | null) => void) | null = null;
  private needsRender = true;

  showGrid = true;
  /** Empty when the selection is cleared; `mesh` when one body of a node was clicked. */
  onSelect: (nodes: SceneNode[], mesh: THREE.Mesh | null) => void = () => {};
  /** While set, clicks in the viewport go here instead of selecting. */
  onClick: ((x: number, y: number) => void) | null = null;
  /** After each rendered frame, to keep page overlays on the model. */
  onFrame: () => void = () => {};
  /** Materials of extra objects that a section should cut too. */
  readonly clipped: THREE.Material[] = [];

  constructor(
    private container: HTMLElement,
    colors: ViewColors,
  ) {
    this.cube = new ViewCube(colors);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, stencil: true, preserveDrawingBuffer: false });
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
    this.cameras = new Cameras(container, this.renderer.domElement, () => this.requestRender());

    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x30343c, 0.9));
    this.scene.add(this.headlight);
    this.scene.add(this.headlight.target);
    this.scene.add(this.active.group);

    this.looks = new Looks(colors);
    this.clipped.push(...this.looks.wires, ...Object.values(this.looks.problems));
    this.cut = new Cut(this.looks);
    this.rays = new Rays(this.cameras, this.cut);

    listen(this.renderer.domElement, {
      click: (x, y) => this.clicked(x, y),
      doubleClick: (x, y) => {
        if (this.onClick || this.cubeRegion(x, y)) return;
        const hit = this.pick(x, y);
        if (hit) this.fit(undefined, true, [hit]);
      },
      hover: (at) => this.hoverCube(at && this.cubeRegion(at.x, at.y)),
    });
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  // ------------------------------------------------------------------ model

  /** Builds the GPU resources for a model; `show` displays it. */
  load(model: DecodedModel): ModelScene {
    return buildScene(model, this.looks);
  }

  /**
   * Shows `next` (or nothing) in place of the current scene. The outgoing scene
   * keeps its view. A scene shown for the first time gets its `settings` (or
   * keeps the current ones) and an isometric view.
   */
  show(next: ModelScene | null) {
    const to = next ?? this.none;
    const from = this.active;
    if (to === from) return;
    this.cameras.stop();
    if (from !== this.none) {
      this.cameras.stopGliding();
      from.view = this.saveView();
    }
    this.scene.remove(from.group);
    this.active = to;
    this.scene.add(to.group);
    this.looks.colorPlainParts(to);
    if (to.view) this.restoreView(to.view);
    else if (to.settings) this.applySettings(to.settings);
    this.applyMode();
    this.updateGrid();
    this.setSection(this.sectionOn);
    if (!to.view && to !== this.none) this.setView("iso", false);
    this.requestRender();
  }

  /** Frees a scene's GPU resources. It must not be shown again. */
  dispose(scene: ModelScene) {
    if (scene === this.none) return;
    if (scene === this.active) this.show(null);
    scene.dispose();
  }

  /** The current display settings, for a scene to start with. */
  settings(): DisplaySettings {
    return {
      mode: this.mode,
      ortho: this.isOrtho,
      section: { on: this.sectionOn, planes: [...this.sectionPlanes] },
    };
  }

  /** The view a scene is shown with now (if shown) or will be restored to. */
  viewOf(scene: ModelScene): ViewState | null {
    return scene === this.active && scene !== this.none ? this.saveView() : scene.view;
  }

  private saveView(): ViewState {
    return { ...this.settings(), ...this.cameras.state() };
  }

  private applySettings(s: DisplaySettings) {
    this.looks.mode = s.mode;
    this.cameras.use(s.ortho);
    this.cut.section = { on: s.section.on, planes: [...s.section.planes] };
  }

  private restoreView(v: ViewState) {
    this.applySettings(v);
    this.cameras.restore(v);
  }

  /** The scene being shown. */
  get current(): ModelScene | null {
    return this.active === this.none ? null : this.active;
  }

  /** Around the model, not exploded. */
  get box() {
    return this.active.box.clone();
  }

  // ---------------------------------------------------------------- display

  get mode() {
    return this.looks.mode;
  }

  setMode(mode: DisplayMode) {
    this.looks.mode = mode;
    this.applyMode();
  }

  get showProblems() {
    return this.looks.showProblems;
  }

  /** Marks the edges found by the mesh check, in all models. */
  setProblems(on: boolean) {
    this.looks.showProblems = on;
    this.applyMode();
  }

  /** Turns the selection colour off, to see a part as it is. */
  setSelectionShown(on: boolean) {
    this.looks.showSelection = on;
    this.applyMode();
  }

  private applyMode() {
    this.looks.apply(this.active);
    this.cut.changed = true;
    this.requestRender();
  }

  /** Changes the theme. Other models get it when they are shown. */
  setColors(colors: ViewColors) {
    this.cube.dispose();
    this.cube = new ViewCube(colors);
    this.looks.setColors(colors, this.active);
    this.applyMode();
    this.updateGrid();
  }

  /** How a body is set to look. */
  appearanceOf(mesh: THREE.Mesh): Appearance {
    return this.active.appearanceOf(mesh);
  }

  /** Gives bodies of a scene (default: the one shown) another look. */
  setAppearance(looks: Iterable<[THREE.Mesh, Appearance]>, scene = this.active) {
    this.looks.setAppearance(looks, scene);
    if (scene !== this.active) return; // showing it does the rest
    this.applyMode();
    this.setSection(this.sectionOn); // cuts new materials too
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
    const box = this.active.shownBox;
    if (this.showGrid && !box.isEmpty()) {
      this.grid = gridUnder(box, this.looks.colors);
      this.scene.add(this.grid);
    }
    this.requestRender();
  }

  // -------------------------------------------------------------- exploding

  get explosion() {
    return this.active.explosion;
  }

  /** Whether there is anything to take apart, and the tree levels to do it at. */
  explodeChoices() {
    return explodeChoices(this.active);
  }

  /** Moves the parts of a scene (default: the one shown) away from its centre. */
  setExplosion(explosion: Explosion, scene = this.active) {
    explode(scene, explosion);
    if (scene !== this.active) return; // showing it does the rest
    this.cut.changed = true;
    this.updateGrid();
    this.setSection(this.sectionOn); // its planes go by the size of what is shown
  }

  /** Where a body is in the assembled model. */
  homeOf(mesh: THREE.Mesh): THREE.Matrix4 {
    return this.active.homeOf(mesh);
  }

  /** How far a body is from there. */
  moved(mesh: THREE.Mesh): THREE.Vector3 {
    const at = new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld);
    return at.sub(new THREE.Vector3().setFromMatrixPosition(this.homeOf(mesh)));
  }

  // ---------------------------------------------------------------- section

  get sectionOn() {
    return this.cut.section.on;
  }

  get sectionPlanes(): readonly SectionPlane[] {
    return this.cut.section.planes;
  }

  /** Cuts away everything behind any of the planes. */
  setSection(on: boolean, planes = this.sectionPlanes) {
    this.cut.set(on, planes, this.active.shownBox);
    for (const m of [...this.looks.materialsOf(this.active), this.looks.edges, ...this.clipped]) m.clippingPlanes = this.cut.planes;
    this.requestRender();
  }

  /** Has the next click choose a face for a section plane. The callback gets null if it hits nothing. */
  pickFace(done: ((plane: SectionPlane | null) => void) | null) {
    this.onPickFace = done;
    this.renderer.domElement.classList.toggle("picking", !!done);
  }

  /** Whether the section removes a point. */
  isCut(p: THREE.Vector3): boolean {
    return this.cut.removes(p);
  }

  // ----------------------------------------------------------------- camera

  setProjection(ortho: boolean) {
    this.cameras.setProjection(ortho);
  }

  /** The one that is looked through. */
  get camera() {
    return this.cameras.current;
  }

  get isOrtho() {
    return this.cameras.isOrtho;
  }

  setView(view: ViewName, animate = true) {
    this.fit(this.cameras.directionOf(view), animate);
  }

  /** Frames the given meshes (default: everything visible). */
  fit(direction?: THREE.Vector3, animate = true, meshes?: THREE.Mesh[]) {
    const box = new THREE.Box3();
    for (const m of meshes ?? this.active.meshes) {
      if (!m.visible) continue;
      const g = m.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      box.union(g.boundingBox!.clone().applyMatrix4(m.matrixWorld));
    }
    if (box.isEmpty()) box.copy(this.active.shownBox);
    if (!box.isEmpty()) this.cameras.frame(box, direction, animate);
  }

  /** A point's position in the viewport, in CSS pixels; null if behind the camera. */
  toScreen(p: THREE.Vector3): THREE.Vector2 | null {
    return this.cameras.toScreen(p);
  }

  /** Units of the model from top to bottom of the viewport; null in perspective. */
  get orthoHeight(): number | null {
    return this.cameras.orthoHeight;
  }

  /** How far the shown model reaches from the middle of an orthographic view, in units. */
  reach(): { x: number; y: number } {
    return this.cameras.reach(this.active.meshes);
  }

  // ------------------------------------------------------------- visibility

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
    this.cut.changed = true;
    this.requestRender();
  }

  showAll(root: SceneNode) {
    this.setNodeVisible(root, true);
  }

  // --------------------------------------------------- selection and picking

  select(nodes: SceneNode[], mesh: THREE.Mesh | null = null) {
    const { selected } = this.active;
    selected.clear();
    const add = (m: THREE.Mesh) => selected.add(m);
    if (mesh) add(mesh);
    else nodes.forEach((n) => collectMeshes(n).forEach(add));
    this.applyMode();
    this.onSelect(nodes, mesh);
  }

  get selection() {
    return [...this.active.selected];
  }

  private clicked(x: number, y: number) {
    const region = this.cubeRegion(x, y);
    if (region) return this.cameras.lookFrom(region);
    if (this.onPickFace) {
      const done = this.onPickFace;
      this.pickFace(null);
      return done(this.rays.face(this.inView(x, y), this.active));
    }
    if (this.onClick) return this.onClick(x, y);
    const hit = this.pick(x, y);
    if (hit) this.select([nodeOf(hit)], hit);
    else this.select([]);
  }

  /** The view cube's region under a page position, if any. */
  private cubeRegion(x: number, y: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return this.cube.regionAt(x - rect.left, y - rect.top, rect.width, this.cameras.current.quaternion);
  }

  private hoverCube(region: THREE.Vector3 | null) {
    if (!this.cube.hover(region)) return;
    this.renderer.domElement.style.cursor = region ? "pointer" : "";
    this.requestRender();
  }

  private pick(x: number, y: number): THREE.Mesh | null {
    return (this.hit(x, y)?.object as THREE.Mesh | undefined) ?? null;
  }

  /** A page position as a point of the view, from -1 to 1. */
  private inView(x: number, y: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
  }

  /** The nearest visible surface under a page position, which can be a cut one. */
  hit(x: number, y: number): Hit | null {
    if (this.cubeRegion(x, y)) return null; // the view cube is in front
    return this.rays.hit(this.inView(x, y), this.active);
  }

  /** Whether `mesh` itself, or its cut surface, hides a point (within `tol`) from the camera. */
  isHidden(p: THREE.Vector3, mesh: THREE.Mesh, tol: number): boolean {
    return this.rays.isHidden(p, mesh, tol, this.active);
  }

  // -------------------------------------------------------------- rendering

  requestRender() {
    this.needsRender = true;
  }

  private resize() {
    this.renderer.setSize(Math.max(1, this.container.clientWidth), Math.max(1, this.container.clientHeight), false);
    this.cameras.shape();
  }

  private tick() {
    this.cameras.controls.update();
    if (!this.needsRender) return;
    this.needsRender = false;
    this.aim();
    this.draw();
  }

  /** The model as shown now, without the background or the orientation marker. */
  snapshot(scale: number, grid: boolean): HTMLCanvasElement {
    const { renderer, scene } = this;
    const size = renderer.getSize(new THREE.Vector2());
    const ratio = renderer.getPixelRatio();
    const gridShown = this.grid?.visible;
    const out = document.createElement("canvas");
    this.cameras.controls.update();
    this.aim();
    try {
      if (this.grid) this.grid.visible = grid;
      renderer.setPixelRatio(scale);
      renderer.setViewport(0, 0, size.x, size.y);
      renderer.clear();
      this.drawCaps();
      renderer.render(scene, this.cameras.current);
      out.width = renderer.domElement.width;
      out.height = renderer.domElement.height;
      // Before the browser next paints, which discards what was drawn.
      out.getContext("2d")!.drawImage(renderer.domElement, 0, 0);
    } finally {
      if (this.grid) this.grid.visible = gridShown ?? true;
      renderer.setPixelRatio(ratio);
      this.draw();
    }
    return out;
  }

  /**
   * Calls `f`, which must not wait, with the view as it is on paper: in other
   * colours and, if `height` is given (orthographic only), with that many units
   * of the model from top to bottom.
   */
  onPaper<T>(colors: ViewColors, height: number | null, f: () => T): T {
    const [before, zoom] = [this.looks.colors, this.cameras.zoom];
    this.cameras.controls.update();
    try {
      this.setColors(colors);
      if (height) this.cameras.setOrthoHeight(height);
      return f();
    } finally {
      this.cameras.zoom = zoom;
      this.setColors(before);
      this.cut.changed = true;
      this.aim();
      this.draw();
    }
  }

  /** The viewport's size in CSS pixels. */
  get size() {
    return this.renderer.getSize(new THREE.Vector2());
  }

  /** Sets the depth range and the headlight for the current camera. */
  private aim() {
    const box = this.active.shownBox;
    const dist = this.cameras.setDepth(box.isEmpty() ? 1 : box.getBoundingSphere(new THREE.Sphere()).radius);
    const camera = this.cameras.current;

    // Headlight from just above-left of the eye.
    const offset = new THREE.Vector3(-0.3, 0.4, 0).applyQuaternion(camera.quaternion);
    this.headlight.position.copy(camera.position).add(offset.multiplyScalar(dist));
    this.headlight.target.position.copy(this.cameras.controls.target);
  }

  private drawCaps() {
    this.cut.draw(this.renderer, this.cameras.current, this.active, this.cameras.height / this.size.y);
  }

  private draw() {
    const { renderer } = this;
    // Viewport/scissor take CSS pixels (the renderer applies the pixel ratio).
    const size = renderer.getSize(new THREE.Vector2());
    const w = size.x;
    const h = size.y;
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, h);
    renderer.clear();
    this.drawCaps();
    renderer.render(this.scene, this.cameras.current);

    this.cube.render(renderer, w, h, this.cameras.current.quaternion);
    this.onFrame();
  }
}
