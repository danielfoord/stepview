// The open files. Each has a tab.

import * as THREE from "three";
import { formatOf, isMesh } from "../formats";
import type { DecodedModel } from "../model";
import { TreeView } from "../tree";
import type { DisplaySettings, ModelScene, SceneNode } from "../viewer/scene";

/** One open file. Its scene, tree and selection live as long as the tab. */
export interface Tab {
  path: string;
  name: string;
  quality: string;
  /** What the lengths of an STL or OBJ file are in, as the user says; the file doesn't. */
  units: string | null;
  /** Display settings when it was opened, used when it is first shown. */
  settings: DisplaySettings;
  /** Waiting for its turn to load, loading, or shown. A ready tab may be reloading. */
  status: "queued" | "loading" | "ready";
  stage: { text: string; frac: number };
  model: DecodedModel | null;
  scene: ModelScene | null;
  loadMs: number;
  tree: TreeView;
  treeHost: HTMLElement;
  treeScroll: number;
  selNodes: SceneNode[];
  selMesh: THREE.Mesh | null;
  el: HTMLElement;
  closed: boolean;
  /** There is a newer version on disk than the one shown. */
  stale: boolean;
  /** Reloading because the file changed: the old version stays on screen meanwhile. */
  quiet: boolean;
  /** Asked to reload while it was loading. */
  again: boolean;
  /** Parts to select once it is loaded. */
  parts: string[];
  /** The KiCad board that it is the STEP file of. */
  board: string | null;
}

/** Where the last units chosen for a file without them are kept, for the next one. */
export const MESH_UNITS = "stl-units";
export const meshUnits = (s: string | null) => (s && ["mm", "cm", "m", "in"].includes(s) ? s : null);

export const files = {
  tabs: [] as Tab[],
  /** The one that is showing. */
  active: null as Tab | null,
  /** Files load one at a time, in the order they were opened. */
  queue: [] as Tab[],
  loading: null as Tab | null,
};

export const root = () => files.active?.scene?.root ?? null;

/** Mesh tabs have no tessellation quality: by the loaded model, else by extension. */
export const isMeshTab = (t: Tab) => isMesh(t.model ? t.model.header.format : formatOf(t.path));
