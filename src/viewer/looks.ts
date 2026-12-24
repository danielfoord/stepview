// What the bodies and their edges are drawn with: display modes, colours, the
// selection, and what the mesh check found.

import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { type Appearance, isOriginal, shownOpacity } from "../appearance";
import { EDGE_KINDS, type EdgeKind } from "../mesh-check";
import type { ViewColors } from "../theme";
import type { DisplayMode, ModelScene } from "./scene";

/** Name of the object that holds the edges found by the mesh check. */
export const PROBLEMS = "problems";

export const SELECT_COLOR = new THREE.Color("#ffb020");

export class Looks {
  mode: DisplayMode = "shaded-edges";
  /** Whether edges found by the mesh check are marked. */
  showProblems = false;
  /** Whether selected parts stand out. */
  showSelection = true;
  readonly edges: THREE.LineBasicMaterial;
  /** Triangle edges in the wireframe mode, of other and of selected parts. */
  readonly wires: [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial];
  readonly problems: Record<EdgeKind, LineMaterial>;

  constructor(public colors: ViewColors) {
    this.edges = new THREE.LineBasicMaterial({
      color: colors.edge,
      transparent: true,
      opacity: 0.75,
    });

    // Double-sided for picking, which goes by the material that is showing.
    const wire = (color: THREE.ColorRepresentation, opacity: number) =>
      new THREE.MeshBasicMaterial({ color, opacity, transparent: true, wireframe: true, depthWrite: false, side: THREE.DoubleSide });
    this.wires = [wire(colors.wire, 0.6), wire(SELECT_COLOR, 1)];

    // Over everything else, or most would be hidden by the model.
    const problem = () => new LineMaterial({ linewidth: 3.5, depthTest: false, transparent: true, toneMapped: false });
    this.problems = { open: problem(), nonManifold: problem(), flipped: problem() };
    this.colorProblems();
  }

  material(scene: ModelScene, color: THREE.Color | null, vertexColors: boolean, opacity = 1) {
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

  /** Gives bodies another look. It shows after `apply`. */
  setAppearance(looks: Iterable<[THREE.Mesh, Appearance]>, scene: ModelScene) {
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
  }

  /** Changes the theme. Other models get it when they are shown. */
  setColors(colors: ViewColors, scene: ModelScene) {
    this.colors = colors;
    this.colorPlainParts(scene);
    this.colorProblems();
  }

  colorPlainParts(scene: ModelScene) {
    for (const m of scene.materials.values()) if (m.userData.plain) m.color.set(this.colors.part);
    for (const [base, h] of scene.highlight) this.tint(base, h);
  }

  private colorProblems() {
    for (const kind of EDGE_KINDS) this.problems[kind].color.set(this.colors[kind]);
  }

  /** Has the bodies of a scene drawn as the settings say. */
  apply(scene: ModelScene) {
    const xray = this.mode === "xray";
    const wireframe = this.mode === "wireframe";
    const surfaces = this.mode !== "edges";
    const edges = this.mode !== "shaded" && !wireframe;
    for (const m of this.materialsOf(scene)) {
      m.opacity = shownOpacity(m.userData.opacity, xray);
      m.transparent = m.opacity < 1;
      m.colorWrite = surfaces;
      m.depthWrite = surfaces && !m.transparent;
      m.needsUpdate = true;
    }
    this.edges.opacity = xray ? 0.45 : this.mode === "edges" ? 0.95 : 0.75;
    this.edges.color.set(this.mode === "edges" ? this.colors.wire : this.colors.edge);
    this.wires[0].color.set(this.colors.wire);
    for (const mesh of scene.meshes) {
      const lit = this.isLit(scene, mesh);
      if (wireframe) mesh.material = this.wires[lit ? 1 : 0];
      else mesh.material = lit ? this.highlightOf(scene, scene.base.get(mesh)!) : scene.base.get(mesh)!;
      const lines = mesh.getObjectByName("edges");
      if (lines) lines.visible = edges;
      const problems = mesh.getObjectByName(PROBLEMS);
      if (problems) problems.visible = this.showProblems;
    }
  }

  /** The materials of a scene's surfaces. */
  materialsOf(scene: ModelScene) {
    return [...scene.materials.values(), ...scene.highlight.values()];
  }

  isLit(scene: ModelScene, mesh: THREE.Mesh) {
    return this.showSelection && scene.selected.has(mesh);
  }

  private highlightOf(scene: ModelScene, base: THREE.Material) {
    let h = scene.highlight.get(base);
    if (!h) {
      h = (base as THREE.MeshStandardMaterial).clone();
      h.emissive = SELECT_COLOR.clone();
      h.emissiveIntensity = 0.45;
      this.tint(base, h);
      scene.highlight.set(base, h);
    }
    return h;
  }

  private tint(base: THREE.Material, highlight: THREE.Material) {
    const [b, h] = [base, highlight] as THREE.MeshStandardMaterial[];
    h.color.copy(b.color);
    if (!h.vertexColors) h.color.lerp(SELECT_COLOR, 0.35);
  }
}
