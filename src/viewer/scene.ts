// A loaded model in the view: its parts, their bodies, and what the user did with them.

import * as THREE from "three";
import { type Appearance, ORIGINAL } from "../appearance";
import { ASSEMBLED, type Explosion } from "../explode";
import type { DecodedModel } from "../model";
import type { SectionPlane, Solid } from "../section";
import type { CameraState } from "./cameras";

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
export interface ViewState extends DisplaySettings, CameraState {}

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

  /** How a body is set to look. */
  appearanceOf(mesh: THREE.Mesh): Appearance {
    return this.looks.get(mesh) ?? ORIGINAL;
  }

  /** Where a body is in the assembled model. */
  homeOf(mesh: THREE.Mesh): THREE.Matrix4 {
    return this.homes.get(mesh) ?? mesh.matrixWorld;
  }

  /** Frees the GPU resources. It must not be shown again. */
  dispose() {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials.values()) m.dispose();
    for (const m of this.highlight.values()) m.dispose();
    this.group.clear();
    this.meshes.length = 0;
    this.geometries.length = 0;
    this.materials.clear();
    this.highlight.clear();
    this.base.clear();
    this.original.clear();
    this.looks.clear();
    this.selected.clear();
    this.solids = [];
    this.units = [];
    this.homes.clear();
    this.moves = null;
    this.capColors.clear();
  }
}

export const nodeOf = (mesh: THREE.Mesh) => (mesh.userData as MeshInfo).node;

/**
 * The box around meshes. Skips any whose own box isn't finite, so that one bad
 * body can't turn the camera maths into NaN.
 */
export function boxOf(meshes: THREE.Mesh[], placement: (m: THREE.Mesh) => THREE.Matrix4, box = new THREE.Box3()) {
  box.makeEmpty();
  for (const m of meshes) {
    const b = m.geometry.boundingBox?.clone().applyMatrix4(placement(m));
    if (b && !b.isEmpty() && [...b.min.toArray(), ...b.max.toArray()].every(Number.isFinite)) box.union(b);
  }
  return box;
}

export function collectMeshes(node: SceneNode, out: THREE.Mesh[] = []): THREE.Mesh[] {
  out.push(...node.meshes);
  node.children.forEach((c) => collectMeshes(c, out));
  return out;
}
