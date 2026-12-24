import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { type Appearance, ORIGINAL, isOriginal, shownOpacity } from "./appearance";
import { Caps, type CapLook } from "./caps";
import { ASSEMBLED, type Explosion, directions, groupUnits, levelChoices } from "./explode";
import { total } from "./mass";
import type { DecodedModel, TreeData } from "./model";
import {
  axisPlane,
  bodyUnits,
  entry,
  facePlane,
  isInside,
  placePlane,
  solids,
  winding,
  type ClosedBody,
  type SectionPlane,
  type Solid,
} from "./section";
import { type Check, EDGE_KINDS, type EdgeKind, lineRanges } from "./mesh-check";
import type { ViewColors } from "./theme";
import { ViewCube } from "./view-cube";

/** A node of the product tree as shown in the UI. Leaves own meshes. */
export interface SceneNode {
  id: number;
  name: string;
  parent: SceneNode | null;
  children: SceneNode[];
  meshes: THREE.Mesh[];
  visible: boolean;
  /** Index into `ModelHeader.products`. */
  product?: number;
  /** `TreeData.occurrence`. */
  occurrence?: string;
}

export interface MeshInfo {
  node: SceneNode;
  /** `InstanceData.body`. */
  body: number;
  shell: number;
  triangles: number;
  faces: number;
  failedFaces: number;
  /** Index into `ModelHeader.bodyInfos`. */
  info?: number;
}

export type DisplayMode = "shaded-edges" | "shaded" | "edges" | "wireframe" | "xray";
export type ViewName = "iso" | "front" | "back" | "top" | "bottom" | "left" | "right";

/** A spot on the model. */
export interface Hit extends THREE.Intersection {
  /** The section plane, if it is on a cut surface. There is no triangle then. */
  cap?: THREE.Plane;
}

/** Display settings that are kept per scene. */
export interface DisplaySettings {
  mode: DisplayMode;
  ortho: boolean;
  section: { on: boolean; planes: SectionPlane[] };
}

/** How a scene was last shown, restored when it is shown again. */
export interface ViewState extends DisplaySettings {
  position: THREE.Vector3;
  target: THREE.Vector3;
  orthoHeight: number;
  orthoZoom: number;
}

/** One loaded model: its GPU resources, selection and saved view. */
export class ModelScene {
  readonly group = new THREE.Group();
  readonly materials = new Map<string, THREE.MeshStandardMaterial>();
  readonly highlight = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  /** What each mesh is drawn with when it isn't selected: its material from the file, or a changed one. */
  readonly base = new Map<THREE.Mesh, THREE.MeshStandardMaterial>();
  readonly original = new Map<THREE.Mesh, THREE.MeshStandardMaterial>();
  /** Bodies that the user gave another look. */
  readonly looks = new Map<THREE.Mesh, Appearance>();
  readonly geometries: THREE.BufferGeometry[] = [];
  readonly meshes: THREE.Mesh[] = [];
  readonly selected = new Set<THREE.Mesh>();
  /** Bodies that a section fills. */
  solids: Solid[] = [];
  /** Colours of cut surfaces, for bodies with several colours. */
  readonly capColors = new Map<THREE.Mesh, THREE.Color>();
  /** Around the assembled model. */
  readonly box = new THREE.Box3();
  /** Around the model as it is shown, which can be exploded. */
  readonly shownBox = new THREE.Box3();
  explosion: Explosion = ASSEMBLED;
  /** Where each body belongs in the model. */
  readonly homes = new Map<THREE.Mesh, THREE.Matrix4>();
  /** Bodies that never come apart: a solid and its cavities. */
  units: THREE.Mesh[][] = [];
  /** How far each body moves when fully exploded, at the level it was worked out for. */
  moves: { level: number; by: Map<THREE.Mesh, THREE.Vector3> } | null = null;
  root: SceneNode | null = null;
  model: DecodedModel | null = null;
  /** Settings for the first time it is shown, with an isometric view. */
  settings: DisplaySettings | null = null;
  /** The view to restore when shown; set when the scene is hidden. */
  view: ViewState | null = null;
}

/** Name of the object that holds the edges found by the mesh check. */
const PROBLEMS = "problems";

const SELECT_COLOR = new THREE.Color("#ffb020");

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  private persp: THREE.PerspectiveCamera;
  private ortho: THREE.OrthographicCamera;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  readonly controls: OrbitControls;

  /** Shown when no model is: empty, never disposed. */
  private readonly none = new ModelScene();
  private active = this.none;
  private grid: THREE.GridHelper | null = null;
  private edgeMaterial: THREE.LineBasicMaterial;
  /** Triangle edges in the wireframe mode, of other and of selected parts. */
  private wireMaterials: [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial];
  private problemMaterials: Record<EdgeKind, LineMaterial>;
  private raycaster = new THREE.Raycaster();
  /** Bumped to cancel a running camera animation. */
  private animation = 0;
  private section: DisplaySettings["section"] = { on: false, planes: [axisPlane("x")] };
  /** The section planes in the model; none if it is off. */
  private clipPlanes: THREE.Plane[] = [];
  private caps = new Caps();
  private capsChanged = true;
  private onPickFace: ((plane: SectionPlane | null) => void) | null = null;
  private needsRender = true;
  private headlight = new THREE.DirectionalLight(0xffffff, 1.6);

  private cube: ViewCube;

  mode: DisplayMode = "shaded-edges";
  showGrid = true;
  /** Whether edges found by the mesh check are marked. */
  showProblems = false;
  /** Whether selected parts stand out. */
  private showSelection = true;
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
    private colors: ViewColors,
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
    // A long lens: at a wider angle, parallel edges visibly run together, which is wrong for parts.
    this.persp = new THREE.PerspectiveCamera(15, 1, 0.1, 1e6);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -1e6, 1e6);
    this.persp.up.set(0, 0, 1);
    this.ortho.up.set(0, 0, 1);
    this.camera = this.persp;
    this.camera.position.set(1, -1, 1);

    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x30343c, 0.9));
    this.scene.add(this.headlight);
    this.scene.add(this.headlight.target);
    this.scene.add(this.active.group);

    this.edgeMaterial = new THREE.LineBasicMaterial({
      color: colors.edge,
      transparent: true,
      opacity: 0.75,
    });

    // Double-sided for picking, which goes by the material that is showing.
    const wire = (color: THREE.ColorRepresentation, opacity: number) =>
      new THREE.MeshBasicMaterial({ color, opacity, transparent: true, wireframe: true, depthWrite: false, side: THREE.DoubleSide });
    this.wireMaterials = [wire(colors.wire, 0.6), wire(SELECT_COLOR, 1)];
    this.clipped.push(...this.wireMaterials);

    // Over everything else, or most would be hidden by the model.
    const problem = () => new LineMaterial({ linewidth: 3.5, depthTest: false, transparent: true, toneMapped: false });
    this.problemMaterials = { open: problem(), nonManifold: problem(), flipped: problem() };
    this.clipped.push(...Object.values(this.problemMaterials));
    this.colorProblems();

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

    this.attachPicking();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  // ------------------------------------------------------------------ model

  private get meshes() {
    return this.active.meshes;
  }

  private get selected() {
    return this.active.selected;
  }

  private get modelBox() {
    return this.active.shownBox;
  }

  /** Builds the GPU resources for a model; `show` displays it. */
  load(model: DecodedModel): ModelScene {
    const scene = new ModelScene();
    scene.model = model;
    const shellGeo = model.shells.map((s) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(s.positions, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(s.normals, 3));
      const colors = s.colors && linearColors(s.colors);
      if (colors) g.setAttribute("color", new THREE.BufferAttribute(colors, 3, true));
      g.setIndex(new THREE.BufferAttribute(s.indices, 1));
      g.computeBoundingSphere();
      g.computeBoundingBox();
      scene.geometries.push(g);
      let edges: THREE.BufferGeometry | null = null;
      if (s.edges.length) {
        edges = new THREE.BufferGeometry();
        edges.setAttribute("position", new THREE.BufferAttribute(s.edges, 3));
        scene.geometries.push(edges);
      }
      // Open meshes have no inside to fill.
      const problems = s.header.check ? this.problemGeometries(s.header.check, s.problems) : [];
      scene.geometries.push(...problems.map((p) => p.geometry));
      const facing = winding(s.positions, s.indices);
      const closed = facing && { winding: facing, void: !!s.header.mass?.void };
      return { g, edges, problems, closed, capColor: colors && averageColor(colors), header: s.header, triangles: s.indices.length / 3 };
    });

    const closed: ClosedBody[] = [];
    let nextId = 0;
    const build = (t: TreeData, parent: SceneNode | null): SceneNode => {
      const node: SceneNode = { id: nextId++, name: t.name, parent, children: [], meshes: [], visible: true, product: t.product, occurrence: t.occurrence };
      const makeMesh = (inst: TreeData["instances"][number], owner: SceneNode) => {
        const sg = shellGeo[inst.shell];
        if (!sg) return;
        const rgb = sg.header.color;
        const color = rgb && new THREE.Color().setRGB(...rgb, THREE.SRGBColorSpace);
        const mat = this.material(scene, color, !!model.shells[inst.shell].colors);
        const mesh = new THREE.Mesh(sg.g, mat);
        scene.original.set(mesh, mat);
        scene.base.set(mesh, mat);
        mesh.matrixAutoUpdate = false;
        mesh.matrix.fromArray(inst.matrix);
        scene.homes.set(mesh, mesh.matrix.clone());
        if (sg.edges) {
          const lines = new THREE.LineSegments(sg.edges, this.edgeMaterial);
          lines.raycast = () => {};
          lines.name = "edges";
          mesh.add(lines);
        }
        if (sg.problems.length) {
          const group = new THREE.Group();
          group.name = PROBLEMS;
          for (const { kind, geometry } of sg.problems) {
            const lines = new LineSegments2(geometry, this.problemMaterials[kind]);
            lines.raycast = () => {};
            lines.renderOrder = 10;
            group.add(lines);
          }
          mesh.add(group);
        }
        const info: MeshInfo = {
          node: owner,
          body: inst.body,
          shell: inst.shell,
          triangles: sg.triangles,
          faces: sg.header.faces,
          failedFaces: sg.header.failedFaces,
          info: inst.info,
        };
        mesh.userData = info;
        if (sg.closed) closed.push({ mesh, ...sg.closed });
        if (sg.capColor) scene.capColors.set(mesh, sg.capColor);
        scene.group.add(mesh);
        scene.meshes.push(mesh);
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
    scene.root = build(model.header.tree, null);
    scene.solids = solids(closed);

    scene.group.updateMatrixWorld(true);
    boxOf(scene.meshes, (m) => m.matrixWorld, scene.box);
    scene.shownBox.copy(scene.box);
    scene.units = bodyUnits(scene.meshes.map((mesh) => ({ mesh, void: !!model.shells[(mesh.userData as MeshInfo).shell].header.mass?.void })));
    return scene;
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
    this.animation++;
    if (from !== this.none) {
      this.stopGliding();
      from.view = this.saveView();
    }
    this.scene.remove(from.group);
    this.active = to;
    this.scene.add(to.group);
    this.colorPlainParts();
    if (to.view) this.restoreView(to.view);
    else if (to.settings) this.applySettings(to.settings);
    this.applyMode();
    this.updateGrid();
    this.setSection(this.section.on);
    if (!to.view && to !== this.none) this.setView("iso", false);
    this.requestRender();
  }

  /** Frees a scene's GPU resources. It must not be shown again. */
  dispose(scene: ModelScene) {
    if (scene === this.none) return;
    if (scene === this.active) this.show(null);
    for (const g of scene.geometries) g.dispose();
    for (const m of scene.materials.values()) m.dispose();
    for (const m of scene.highlight.values()) m.dispose();
    scene.group.clear();
    scene.meshes.length = 0;
    scene.geometries.length = 0;
    scene.materials.clear();
    scene.highlight.clear();
    scene.base.clear();
    scene.original.clear();
    scene.looks.clear();
    scene.selected.clear();
    scene.solids = [];
    scene.units = [];
    scene.homes.clear();
    scene.moves = null;
    scene.capColors.clear();
  }

  /** The current display settings, for a scene to start with. */
  settings(): DisplaySettings {
    return {
      mode: this.mode,
      ortho: this.isOrtho,
      section: { on: this.section.on, planes: [...this.section.planes] },
    };
  }

  /** The view a scene is shown with now (if shown) or will be restored to. */
  viewOf(scene: ModelScene): ViewState | null {
    return scene === this.active && scene !== this.none ? this.saveView() : scene.view;
  }

  private saveView(): ViewState {
    return {
      ...this.settings(),
      position: this.camera.position.clone(),
      target: this.controls.target.clone(),
      orthoHeight: this.ortho.userData.height ?? 2,
      orthoZoom: this.ortho.zoom,
    };
  }

  private applySettings(s: DisplaySettings) {
    this.mode = s.mode;
    this.camera = s.ortho ? this.ortho : this.persp;
    this.controls.object = this.camera;
    this.section = { on: s.section.on, planes: [...s.section.planes] };
  }

  private restoreView(v: ViewState) {
    this.applySettings(v);
    this.camera.position.copy(v.position);
    this.controls.target.copy(v.target);
    this.ortho.userData.height = v.orthoHeight;
    this.ortho.zoom = v.orthoZoom;
    this.resize();
    this.controls.update();
  }

  /** The scene being shown. */
  get current(): ModelScene | null {
    return this.active === this.none ? null : this.active;
  }

  get hasModel() {
    return this.active !== this.none;
  }

  /** Around the model, not exploded. */
  get box() {
    return this.active.box.clone();
  }

  private material(scene: ModelScene, color: THREE.Color | null, vertexColors: boolean, opacity = 1) {
    const c = color ?? new THREE.Color(this.colors.part);
    // Parts without a colour change it with the theme, so they don't share a material.
    const plain = !color && !vertexColors;
    const key = `${plain ? "plain" : c.getHexString()}|${vertexColors}|${opacity}`;
    let m = scene.materials.get(key);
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
      m.userData = { plain, opacity };
      scene.materials.set(key, m);
    }
    return m;
  }

  // ----------------------------------------------------------- appearance

  /** How a body is set to look. */
  appearanceOf(mesh: THREE.Mesh, scene = this.active): Appearance {
    return scene.looks.get(mesh) ?? ORIGINAL;
  }

  /** Gives bodies of a scene (default: the one shown) another look. */
  setAppearance(looks: Iterable<[THREE.Mesh, Appearance]>, scene = this.active) {
    for (const [mesh, look] of looks) {
      const original = scene.original.get(mesh);
      if (!original) continue;
      if (isOriginal(look)) {
        scene.looks.delete(mesh);
        scene.base.set(mesh, original);
        continue;
      }
      scene.looks.set(mesh, look);
      const vertexColors = !look.color && original.vertexColors;
      const color = look.color ? new THREE.Color(look.color) : original.userData.plain || vertexColors ? null : original.color;
      scene.base.set(mesh, this.material(scene, color, vertexColors, look.opacity));
    }
    // Trying out colours would otherwise leave a material behind for each.
    const used = new Set([...scene.base.values(), ...scene.original.values()]);
    for (const [key, m] of scene.materials) {
      if (used.has(m)) continue;
      scene.materials.delete(key);
      scene.highlight.get(m)?.dispose();
      scene.highlight.delete(m);
      m.dispose();
    }
    if (scene !== this.active) return; // showing it does the rest
    this.applyMode();
    this.setSection(this.section.on); // cuts new materials too
  }

  /** Turns the selection colour off, to see a part as it is. */
  setSelectionShown(on: boolean) {
    this.showSelection = on;
    this.applyMode();
  }

  private isLit(mesh: THREE.Mesh) {
    return this.showSelection && this.selected.has(mesh);
  }

  private problemGeometries(check: Check, lines: Float32Array) {
    const ranges = lineRanges(check);
    return EDGE_KINDS.filter((kind) => check[kind]).map((kind) => {
      const [first, count] = ranges[kind];
      return { kind, geometry: new LineSegmentsGeometry().setPositions(lines.slice(first, first + count)) };
    });
  }

  private colorProblems() {
    for (const kind of EDGE_KINDS) this.problemMaterials[kind].color.set(this.colors[kind]);
  }

  private highlightOf(base: THREE.Material) {
    let h = this.active.highlight.get(base);
    if (!h) {
      h = (base as THREE.MeshStandardMaterial).clone();
      h.emissive = SELECT_COLOR.clone();
      h.emissiveIntensity = 0.45;
      this.tint(base, h);
      this.active.highlight.set(base, h);
    }
    return h;
  }

  private tint(base: THREE.Material, highlight: THREE.Material) {
    const [b, h] = [base, highlight] as THREE.MeshStandardMaterial[];
    h.color.copy(b.color);
    if (!h.vertexColors) h.color.lerp(SELECT_COLOR, 0.35);
  }

  // -------------------------------------------------------------- display

  /** Changes the theme. Other models get it when they are shown. */
  setColors(colors: ViewColors) {
    this.colors = colors;
    this.cube.dispose();
    this.cube = new ViewCube(colors);
    this.colorPlainParts();
    this.colorProblems();
    this.applyMode();
    this.updateGrid();
  }

  private colorPlainParts() {
    for (const m of this.active.materials.values()) if (m.userData.plain) m.color.set(this.colors.part);
    for (const [base, h] of this.active.highlight) this.tint(base, h);
  }

  setMode(mode: DisplayMode) {
    this.mode = mode;
    this.applyMode();
  }

  /** Marks the edges found by the mesh check, in all models. */
  setProblems(on: boolean) {
    this.showProblems = on;
    this.applyMode();
  }

  private allMaterials() {
    return [...this.active.materials.values(), ...this.active.highlight.values()];
  }

  private applyMode() {
    const xray = this.mode === "xray";
    const wireframe = this.mode === "wireframe";
    const surfaces = this.mode !== "edges";
    const edges = this.mode !== "shaded" && !wireframe;
    for (const m of this.allMaterials()) {
      m.opacity = shownOpacity(m.userData.opacity, xray);
      m.transparent = m.opacity < 1;
      m.colorWrite = surfaces;
      m.depthWrite = surfaces && !m.transparent;
      m.needsUpdate = true;
    }
    this.edgeMaterial.opacity = xray ? 0.45 : this.mode === "edges" ? 0.95 : 0.75;
    this.edgeMaterial.color.set(this.mode === "edges" ? this.colors.wire : this.colors.edge);
    this.wireMaterials[0].color.set(this.colors.wire);
    for (const mesh of this.meshes) {
      const lit = this.isLit(mesh);
      if (wireframe) mesh.material = this.wireMaterials[lit ? 1 : 0];
      else mesh.material = lit ? this.highlightOf(this.baseOf(mesh)) : this.baseOf(mesh);
      const lines = mesh.getObjectByName("edges");
      if (lines) lines.visible = edges;
      const problems = mesh.getObjectByName(PROBLEMS);
      if (problems) problems.visible = this.showProblems;
    }
    this.capsChanged = true;
    this.requestRender();
  }

  private baseOf(mesh: THREE.Mesh): THREE.MeshStandardMaterial {
    return this.active.base.get(mesh)!;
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
    const grid = new THREE.GridHelper(extent, divisions, this.colors.gridAxis, this.colors.grid);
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

  // ------------------------------------------------------------- exploding

  get explosion() {
    return this.active.explosion;
  }

  /** Whether there is anything to take apart, and the tree levels to do it at. */
  explodeChoices() {
    const { units } = this.active;
    return { parts: units.length, levels: levelChoices(units, nodeOf) };
  }

  /** Moves the parts of a scene (default: the one shown) away from its centre. */
  setExplosion(explosion: Explosion, scene = this.active) {
    const { level, amount } = explosion;
    scene.explosion = explosion;
    if (scene.moves?.level !== level) {
      const middle = (meshes: THREE.Mesh[]) => this.middle(meshes, scene);
      const groups = groupUnits(scene.units, nodeOf, level);
      scene.moves = { level, by: directions(groups, middle, middle(scene.meshes) ?? new THREE.Vector3()) };
    }
    const shift = new THREE.Matrix4();
    for (const [mesh, home] of scene.homes) {
      shift.makeTranslation(scene.moves.by.get(mesh)!.clone().multiplyScalar(amount));
      mesh.matrix.multiplyMatrices(shift, home);
      mesh.updateMatrixWorld(true);
    }
    boxOf(scene.meshes, (m) => m.matrixWorld, scene.shownBox);
    if (scene !== this.active) return; // showing it does the rest
    this.capsChanged = true;
    this.updateGrid();
    this.setSection(this.section.on); // its planes go by the size of what is shown
  }

  /** Where a body is in the assembled model. */
  homeOf(mesh: THREE.Mesh, scene = this.active): THREE.Matrix4 {
    return scene.homes.get(mesh) ?? mesh.matrixWorld;
  }

  /** How far a body is from there. */
  moved(mesh: THREE.Mesh): THREE.Vector3 {
    const at = new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld);
    return at.sub(new THREE.Vector3().setFromMatrixPosition(this.homeOf(mesh)));
  }

  /** The centroid of bodies in the assembled model, or the middle of their box if they have none. */
  private middle(meshes: THREE.Mesh[], scene: ModelScene): THREE.Vector3 | null {
    const shells = scene.model!.header.shells;
    const bodies = meshes.flatMap((m) => {
      const { mass } = shells[(m.userData as MeshInfo).shell];
      return mass ? [{ mass, matrix: this.homeOf(m, scene) }] : [];
    });
    const centroid = bodies.length === meshes.length ? total(bodies).centroid : null;
    if (centroid?.toArray().every(Number.isFinite)) return centroid;
    const box = boxOf(meshes, (m) => this.homeOf(m, scene));
    return box.isEmpty() ? null : box.getCenter(new THREE.Vector3());
  }

  // -------------------------------------------------------------- section

  get sectionOn() {
    return this.section.on;
  }

  get sectionPlanes(): readonly SectionPlane[] {
    return this.section.planes;
  }

  /** Cuts away everything behind any of the planes. */
  setSection(on: boolean, planes: readonly SectionPlane[] = this.section.planes) {
    this.section = { on, planes: [...planes] };
    this.clipPlanes = on && !this.modelBox.isEmpty() ? planes.map((p) => placePlane(p, this.modelBox)) : [];
    for (const m of [...this.allMaterials(), this.edgeMaterial, ...this.clipped]) m.clippingPlanes = this.clipPlanes;
    this.requestRender();
  }

  /** Has the next click choose a face for a section plane. The callback gets null if it hits nothing. */
  pickFace(done: ((plane: SectionPlane | null) => void) | null) {
    this.onPickFace = done;
    this.renderer.domElement.classList.toggle("picking", !!done);
  }

  private facePlaneAt(x: number, y: number): SectionPlane | null {
    const hit = this.hit(x, y);
    if (!hit) return null;
    const normal = hit.cap
      ? hit.cap.normal.clone()
      : hit.face!.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld));
    // Towards the viewer, also if the mesh is inside out.
    if (normal.dot(this.raycaster.ray.direction) > 0) normal.negate();
    return facePlane(hit.point, normal, this.modelBox);
  }

  /** Whether cut solids are filled: not where one can see through them. */
  private get capped() {
    return this.clipPlanes.length > 0 && (this.mode === "shaded" || this.mode === "shaded-edges");
  }

  /** Whether a cut solid is filled; see-through ones are not, as in X-ray. */
  private isFilled(solid: Solid) {
    const { mesh } = solid[0];
    return mesh.visible && this.appearanceOf(mesh).opacity === 1;
  }

  private updateCaps() {
    this.capsChanged = false;
    const looks: CapLook[] = [];
    this.active.solids.forEach((solid, hatch) => {
      if (!this.isFilled(solid)) return;
      const { mesh } = solid[0];
      const base = this.baseOf(mesh);
      const lit = this.isLit(mesh);
      const plain = base.userData.plain && !lit;
      const color = plain ? new THREE.Color(this.colors.cut) : ((base.vertexColors && this.active.capColors.get(mesh)) || base.color).clone();
      if (lit) color.lerp(SELECT_COLOR, 0.6);
      looks.push({ solid, color, hatch });
    });
    this.caps.set(looks);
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

  /** Turns to look from `dir`, keeping the target and the zoom. */
  lookFrom(dir: THREE.Vector3, animate = true) {
    const d = dir.clone();
    // Straight up or down has no "up" direction: lean a hair to the front.
    if (!d.x && !d.y) d.y = -1e-4;
    const target = this.controls.target.clone();
    const dist = this.camera.position.distanceTo(target);
    this.moveTo(target, target.clone().addScaledVector(d.normalize(), dist), this.ortho.zoom, animate);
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
    this.moveTo(endTarget, endPos, 1, animate);
  }

  /** Applies what is left of a drag's damped motion at once. */
  private stopGliding() {
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = true;
  }

  private moveTo(endTarget: THREE.Vector3, endPos: THREE.Vector3, endZoom: number, animate: boolean) {
    this.stopGliding(); // or it would turn the camera away from the new view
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
      this.ortho.zoom = THREE.MathUtils.lerp(startZoom, endZoom, e);
      this.resize();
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
    this.capsChanged = true;
    this.requestRender();
  }

  showAll(root: SceneNode) {
    this.setNodeVisible(root, true);
  }

  // ------------------------------------------------------------ selection

  select(nodes: SceneNode[], mesh: THREE.Mesh | null = null) {
    this.selected.clear();
    const add = (m: THREE.Mesh) => this.selected.add(m);
    if (mesh) add(mesh);
    else nodes.forEach((n) => collectMeshes(n).forEach(add));
    this.applyMode();
    this.onSelect(nodes, mesh);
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
      const region = this.cubeRegion(e.clientX, e.clientY);
      if (region) return this.lookFrom(region);
      if (this.onPickFace) {
        const done = this.onPickFace;
        this.pickFace(null);
        return done(this.facePlaneAt(e.clientX, e.clientY));
      }
      if (this.onClick) return this.onClick(e.clientX, e.clientY);
      const hit = this.pick(e.clientX, e.clientY);
      if (hit) this.select([(hit.userData as MeshInfo).node], hit);
      else this.select([]);
    });
    // Not while dragging, which turns the model (also when it starts on the cube).
    el.addEventListener("pointermove", (e) => this.hoverCube(e.buttons ? null : this.cubeRegion(e.clientX, e.clientY)));
    el.addEventListener("pointerleave", () => this.hoverCube(null));
    el.addEventListener("dblclick", (e) => {
      if (this.onClick || this.cubeRegion(e.clientX, e.clientY)) return;
      const hit = this.pick(e.clientX, e.clientY);
      if (hit) this.fit(undefined, true, [hit]);
    });
  }

  /** The view cube's region under a page position, if any. */
  private cubeRegion(x: number, y: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return this.cube.regionAt(x - rect.left, y - rect.top, rect.width, this.camera.quaternion);
  }

  private hoverCube(region: THREE.Vector3 | null) {
    if (!this.cube.hover(region)) return;
    this.renderer.domElement.style.cursor = region ? "pointer" : "";
    this.requestRender();
  }

  private pick(x: number, y: number): THREE.Mesh | null {
    return (this.hit(x, y)?.object as THREE.Mesh | undefined) ?? null;
  }

  /** The nearest visible surface under a page position, which can be a cut one. */
  hit(x: number, y: number): Hit | null {
    if (this.cubeRegion(x, y)) return null; // the view cube is in front
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    if (this.capped) {
      const e = entry(this.raycaster.ray, this.clipPlanes);
      const solid = e && this.active.solids.find((s) => this.isFilled(s) && isInside(this.raycaster, e.distance, s));
      if (solid) {
        const point = this.raycaster.ray.at(e.distance, new THREE.Vector3());
        return { distance: e.distance, point, object: solid[0].mesh, cap: e.plane };
      }
    }
    const candidates = this.meshes.filter((m) => m.visible);
    const hits = this.raycaster.intersectObjects(candidates, false);
    return hits.find((h) => !this.isCut(h.point)) ?? null;
  }

  /** Whether the section removes a point. */
  isCut(p: THREE.Vector3): boolean {
    return this.clipPlanes.some((c) => c.distanceToPoint(p) < 0);
  }

  /** Whether `mesh` itself, or its cut surface, hides a point (within `tol`) from the camera. */
  isHidden(p: THREE.Vector3, mesh: THREE.Mesh, tol: number): boolean {
    const ndc = p.clone().project(this.camera);
    this.raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), this.camera);
    const { origin, direction } = this.raycaster.ray;
    const depth = p.clone().sub(origin).dot(direction);
    if (this.capped) {
      const e = entry(this.raycaster.ray, this.clipPlanes);
      const solid = this.active.solids.find((s) => s.some((l) => l.mesh === mesh));
      if (e && solid && this.isFilled(solid) && e.distance < depth - tol && isInside(this.raycaster, e.distance, solid)) return true;
    }
    return this.raycaster
      .intersectObject(mesh, false)
      .some((h) => h.distance < depth - tol && !this.isCut(h.point));
  }

  /** A point's position in the viewport, in CSS pixels; null if behind the camera. */
  toScreen(p: THREE.Vector3): THREE.Vector2 | null {
    if (this.camera === this.persp && p.clone().applyMatrix4(this.camera.matrixWorldInverse).z >= 0) return null;
    const ndc = p.clone().project(this.camera);
    const { clientWidth: w, clientHeight: h } = this.container;
    return new THREE.Vector2(((ndc.x + 1) / 2) * w, ((1 - ndc.y) / 2) * h);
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
    this.aim();
    this.draw();
  }

  /** The model as shown now, without the background or the orientation marker. */
  snapshot(scale: number, grid: boolean): HTMLCanvasElement {
    const { renderer, scene, camera } = this;
    const size = renderer.getSize(new THREE.Vector2());
    const ratio = renderer.getPixelRatio();
    const gridShown = this.grid?.visible;
    const out = document.createElement("canvas");
    this.controls.update();
    this.aim();
    try {
      if (this.grid) this.grid.visible = grid;
      renderer.setPixelRatio(scale);
      renderer.setViewport(0, 0, size.x, size.y);
      renderer.clear();
      this.drawCaps();
      renderer.render(scene, camera);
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
    const [before, zoom] = [this.colors, this.ortho.zoom];
    this.controls.update();
    try {
      this.setColors(colors);
      if (height) this.setOrthoHeight(height);
      return f();
    } finally {
      this.ortho.zoom = zoom;
      this.ortho.updateProjectionMatrix();
      this.setColors(before);
      this.capsChanged = true;
      this.aim();
      this.draw();
    }
  }

  private setOrthoHeight(height: number) {
    this.ortho.zoom = (this.ortho.userData.height ?? 2) / height;
    this.ortho.updateProjectionMatrix();
  }

  /** Units of the model from top to bottom of the viewport; null in perspective. */
  get orthoHeight(): number | null {
    return this.isOrtho ? (this.ortho.userData.height ?? 2) / this.ortho.zoom : null;
  }

  /** How far the shown model reaches from the middle of an orthographic view, in units. */
  reach(): { x: number; y: number } {
    const inverse = this.camera.matrixWorld.clone().invert();
    const out = { x: 0, y: 0 };
    for (const mesh of this.meshes) {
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

  /** The viewport's size in CSS pixels. */
  get size() {
    return this.renderer.getSize(new THREE.Vector2());
  }

  /** Sets the depth range and the headlight for the current camera. */
  private aim() {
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
  }

  private drawCaps() {
    if (!this.capped) return;
    if (this.capsChanged) this.updateCaps();
    const height = this.isOrtho
      ? (this.ortho.userData.height ?? 2) / this.ortho.zoom
      : 2 * this.camera.position.distanceTo(this.controls.target) * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    this.caps.draw(this.renderer, this.camera, this.clipPlanes, height / this.size.y);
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
    renderer.render(this.scene, this.camera);

    this.cube.render(renderer, w, h, this.camera.quaternion);
    this.onFrame();
  }
}

const nodeOf = (mesh: THREE.Mesh) => (mesh.userData as MeshInfo).node;

/**
 * The box around meshes. Skips any whose own box isn't finite, so that one bad
 * body can't turn the camera maths into NaN.
 */
function boxOf(meshes: THREE.Mesh[], placement: (m: THREE.Mesh) => THREE.Matrix4, box = new THREE.Box3()) {
  box.makeEmpty();
  for (const m of meshes) {
    const b = m.geometry.boundingBox?.clone().applyMatrix4(placement(m));
    if (b && !b.isEmpty() && [...b.min.toArray(), ...b.max.toArray()].every(Number.isFinite)) box.union(b);
  }
  return box;
}

/** Vertex colours are used as they are, so they have to be linear: three.js converts only materials. */
function linearColors(srgb: Uint8Array): Uint16Array {
  const linear = Uint16Array.from({ length: 256 }, (_, v) => Math.round(new THREE.Color().setRGB(v / 255, 0, 0, THREE.SRGBColorSpace).r * 65535));
  return Uint16Array.from(srgb, (v) => linear[v]);
}

/** The average of a body's vertex colours. */
function averageColor(rgb: Uint16Array) {
  const sum = [0, 0, 0];
  for (let i = 0; i < rgb.length; i++) sum[i % 3] += rgb[i];
  const [r, g, b] = sum.map((s) => s / (rgb.length / 3) / 65535);
  return new THREE.Color(r, g, b);
}

export function collectMeshes(node: SceneNode, out: THREE.Mesh[] = []): THREE.Mesh[] {
  out.push(...node.meshes);
  node.children.forEach((c) => collectMeshes(c, out));
  return out;
}
