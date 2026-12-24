// The parts list of a printed page.

import { countParts, type PartRow } from "../page";
import { labelOf } from "../tree-search";
import { collectMeshes, type MeshInfo, type SceneNode } from "../viewer/scene";
import { files, root } from "./files";

/** The visible parts. The bodies of one product are one part. */
export function shownParts(): PartRow[] {
  const header = files.active?.model?.header;
  const out: Omit<PartRow, "count">[] = [];
  const add = (n: SceneNode) => {
    const meshes = collectMeshes(n);
    if (!meshes.some((m) => m.visible)) return;
    const product = n.product === undefined ? null : header?.products?.[n.product];
    const info = (meshes[0].userData as MeshInfo).info;
    const properties = [...(product?.properties ?? []), ...((info !== undefined && header?.bodyInfos?.[info]?.properties) || [])];
    const value = (name: string) => properties.find((p) => p.name === name)?.value ?? "";
    out.push({ name: labelOf(n), number: product?.id && product.id !== n.name ? product.id : value("Part number"), material: value("Material") });
  };
  const walk = (n: SceneNode) => {
    const bodies = n.product !== undefined && n.children.every((c) => c.product === undefined && !c.children.length);
    if (!n.children.length || bodies) add(n);
    else n.children.forEach(walk);
  };
  const r = root();
  if (r) walk(r);
  return countParts(out);
}
