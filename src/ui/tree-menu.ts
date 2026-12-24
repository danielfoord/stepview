// The menu of a row of the tree.

import { common, isOriginal } from "../appearance";
import { type MenuTarget, TreeMenu } from "../tree-menu";
import { labelOf } from "../tree-search";
import { collectMeshes, type SceneNode } from "../viewer/scene";
import { files } from "./files";
import { renderSelection } from "./selection";
import { fmt } from "./table";
import { viewer } from "./viewer";
import { isolate, setVisible } from "./visibility";

export const treeMenu = new TreeMenu();

/** The menu of a row; for all selected parts if it is one of them. */
export function showTreeMenu(node: SceneNode, x: number, y: number) {
  const tab = files.active;
  if (!tab) return;
  const nodes = tab.selNodes.includes(node) ? tab.selNodes : [node];
  const meshes = [...new Set(nodes.flatMap((n) => collectMeshes(n)))];
  const target = (): MenuTarget => {
    const looks = meshes.map((m) => viewer.appearanceOf(m));
    return {
      title: nodes.length === 1 ? labelOf(node) : `${fmt.format(nodes.length)} selected`,
      visible: nodes.some((n) => n.visible),
      look: common(looks),
      changed: !looks.every(isOriginal),
    };
  };
  treeMenu.open(x, y, target(), {
    isolate: () => isolate(nodes),
    setVisible: (v) => setVisible(nodes, v),
    setLook: (change) => {
      viewer.setAppearance(meshes.map((m) => [m, { ...viewer.appearanceOf(m), ...change }]));
      renderSelection(tab.selNodes, tab.selMesh);
      return target();
    },
    closed: () => {
      tab.tree.mark([]);
      viewer.setSelectionShown(true);
    },
  });
  tab.tree.mark(nodes);
  // The selection colour would hide the one being chosen.
  viewer.setSelectionShown(false);
}
