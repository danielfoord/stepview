// Opening files and loading them, also again.

import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import * as THREE from "three";
import type { Appearance } from "../appearance";
import { dialogFilters, lacksUnits } from "../formats";
import { decodeModel } from "../model";
import { matchTrees } from "../tree-match";
import { named } from "../tree-search";
import { collectMeshes, type ModelScene, type SceneNode } from "../viewer/scene";
import { findBoard } from "./board";
import { $ } from "./dom";
import { files, isMeshTab, type Tab } from "./files";
import { setStage, syncLoading } from "./progress";
import { activate, addTab, closeTab, renderTabs } from "./tabs";
import { toast } from "./toast";
import { syncToolbar } from "./toolbar";
import { viewer } from "./viewer";

export async function chooseFiles() {
  const picked = await open({
    multiple: true,
    directory: false,
    filters: dialogFilters(),
  });
  if (picked?.length) openPaths(picked);
}

/** Opens each file in a tab (or finds its tab) and shows the first. */
export function openPaths(paths: string[]) {
  let first: Tab | null = null;
  for (const path of paths) {
    const tab = files.tabs.find((t) => t.path === path) ?? addTab(path);
    first ??= tab;
  }
  if (first) activate(first);
  pump();
}

async function pump() {
  if (files.loading) return;
  while (files.queue.length) {
    const tab = files.queue.shift()!;
    files.loading = tab;
    try {
      await load(tab);
    } finally {
      files.loading = null;
    }
  }
}

async function load(tab: Tab) {
  tab.status = "loading";
  setStage(tab, "Reading file…", 0);
  renderTabs();
  syncToolbar();
  const t0 = performance.now();
  const wasStale = tab.stale;
  tab.stale = false; // unless it changes again from here on
  try {
    const buf = await invoke<ArrayBuffer>("open_model", { path: tab.path, quality: tab.quality, reload: !!tab.scene });
    if (tab.closed) return;
    setStage(tab, "Uploading to GPU…", 1);
    await nextFrame();
    if (tab.closed) return;
    const decoded = decodeModel(buf);
    if (lacksUnits(decoded.header.format)) decoded.header.units = tab.units;
    const old = tab.scene;
    const scene = viewer.load(decoded);
    scene.settings = tab.settings;
    // A reload (new quality) keeps the camera and settings it had.
    if (old) scene.view = viewer.viewOf(old);
    tab.model = decoded;
    tab.scene = scene;
    tab.loadMs = performance.now() - t0;
    if (old?.root && scene.root) {
      keepTreeState(tab, old, matchTrees(old.root, scene.root));
    } else {
      tab.selNodes = [];
      tab.selMesh = null;
      tab.tree.set(scene.root);
    }
    tab.status = "ready";
    if (files.active === tab) activate(tab);
    else renderTabs();
    showParts(tab);
    void findBoard(tab);
    if (old) viewer.dispose(old);
    if (tab.quiet) toast(`${tab.name} changed on disk and was reloaded.`);
    if (decoded.header.failedShells > 0) {
      toast(`${tab.name}: ${decoded.header.failedShells} body(ies) could not be tessellated and are not shown.`);
    }
  } catch (err) {
    console.error(err);
    if (tab.closed) return;
    toast(tab.quiet ? `${tab.name} changed, but the new version can't be opened: ${err}` : `${tab.name}: ${err}`, true);
    if (tab.scene) {
      // A failed reload keeps the model it had.
      tab.status = "ready";
      tab.stale ||= wasStale || tab.quiet;
      renderTabs();
      if (files.active === tab) syncLoading();
    } else {
      closeTab(tab);
    }
  } finally {
    tab.quiet = false;
    if (files.active === tab) syncToolbar();
    if (tab.again && !tab.closed) reload(tab, true);
    tab.again = false;
  }
}

/** Selects the parts that a link asked for, and moves the camera to them. */
export function showParts(tab: Tab) {
  if (!tab.scene?.root || !tab.parts.length) return;
  const { nodes, missing } = named(tab.scene.root, tab.parts);
  tab.parts = [];
  if (missing.length) toast(`${tab.name} has no part called ${missing.map((m) => `“${m}”`).join(", ")}.`, true);
  if (!nodes.length) return;
  if (tab !== files.active) {
    tab.selNodes = nodes; // selected when the tab is shown
    tab.selMesh = null;
    return;
  }
  viewer.select(nodes);
  viewer.fit(undefined, true, nodes.flatMap((n) => collectMeshes(n)));
}

/** Loads a tab's file again. `quiet` leaves the old version usable meanwhile. */
export function reload(tab: Tab, quiet: boolean) {
  if (tab.status === "loading") tab.again = true;
  if (tab.status !== "ready") return; // waiting to be loaded anyway
  tab.status = "queued";
  tab.quiet = quiet;
  tab.stage = { text: "Waiting for other files…", frac: 0 };
  files.queue.push(tab);
  renderTabs();
  if (tab === files.active) syncLoading();
  pump();
}

/** Carries what is hidden, recoloured, selected and open over to the nodes of a reloaded model, and how far it is exploded. */
function keepTreeState(tab: Tab, old: ModelScene, pairs: Map<SceneNode, SceneNode>) {
  const same = (nodes: SceneNode[]) => nodes.flatMap((n) => pairs.get(n) ?? []);
  for (const [from, to] of pairs) if (!from.visible) viewer.setNodeVisible(to, false);
  const looks: [THREE.Mesh, Appearance][] = [];
  for (const [from, to] of pairs) {
    from.meshes.forEach((m, i) => {
      const look = old.looks.get(m);
      if (look && to.meshes[i]) looks.push([to.meshes[i], look]);
    });
  }
  viewer.setAppearance(looks, tab.scene!);
  if (old.explosion.amount) viewer.setExplosion(old.explosion, tab.scene!);
  const mesh = tab.selMesh ? (tab.selNodes[0]?.meshes.indexOf(tab.selMesh) ?? -1) : -1;
  const open = same(tab.tree.openNodes);
  if (tab === files.active) tab.treeScroll = $("#tree").scrollTop;
  tab.selNodes = same(tab.selNodes);
  tab.selMesh = tab.selNodes[0]?.meshes[mesh] ?? null;
  tab.tree.set(tab.scene!.root, open);
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

$("#btn-open").addEventListener("click", chooseFiles);
$("#tab-add").addEventListener("click", chooseFiles);

$("#link-open").addEventListener("click", (e) => {
  e.preventDefault();
  chooseFiles();
});

$<HTMLSelectElement>("#sel-quality").addEventListener("change", (e) => {
  const quality = (e.target as HTMLSelectElement).value;
  if (!files.active || files.active.quality === quality || isMeshTab(files.active)) return;
  files.active.quality = quality;
  reload(files.active, false);
});
