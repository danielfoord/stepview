// Hiding and showing parts.

import { collectMeshes, type SceneNode } from "../viewer/scene";
import { files, root } from "./files";
import { renderStats } from "./stats";
import { viewer } from "./viewer";

export function setVisible(nodes: SceneNode[], visible: boolean) {
  for (const n of nodes) viewer.setNodeVisible(n, visible);
  files.active?.tree.refresh();
  renderStats();
}

export function isolate(nodes: SceneNode[]) {
  const r = root();
  if (!r) return;
  viewer.setNodeVisible(r, false);
  for (const n of nodes) viewer.setNodeVisible(n, true);
  files.active?.tree.refresh();
  renderStats();
  viewer.fit(undefined, true, nodes.flatMap((n) => collectMeshes(n)));
}

export function showAll() {
  const r = root();
  if (!r) return;
  viewer.showAll(r);
  files.active?.tree.refresh();
  renderStats();
}
