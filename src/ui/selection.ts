// The panel about the selected parts.

import { invoke } from "@tauri-apps/api/core";
import * as THREE from "three";
import { common } from "../appearance";
import { referencesOf } from "../boardview";
import { isMesh } from "../formats";
import { sections } from "../metadata";
import { labelOf } from "../tree-search";
import { collectMeshes, type MeshInfo, type SceneNode } from "../viewer/scene";
import { $, markOf } from "./dom";
import { files } from "./files";
import { jobviewPart, onJobviewChange } from "./jobview";
import { dims, fmt, massOf, propsTable } from "./table";
import { toast } from "./toast";
import { viewer } from "./viewer";
import { isolate, setVisible } from "./visibility";

/** What the file says about a part besides its shape. */
function metadata(node: SceneNode, meshes: THREE.Mesh[]) {
  const header = files.active?.model?.header;
  // A body of a part with several has the product above it.
  const index = node.product ?? (node.children.length ? undefined : node.parent?.product);
  const product = index === undefined ? null : (header?.products?.[index] ?? null);
  const info = meshes.length === 1 ? (meshes[0].userData as MeshInfo).info : undefined;
  const body = info === undefined ? null : (header?.bodyInfos?.[info] ?? null);
  return sections(node.name, product, body, node.product !== undefined).flatMap(({ title, rows }) => {
    const head = document.createElement("div");
    head.className = "sel-section";
    head.textContent = title;
    return [head, propsTable(rows)];
  });
}

export function renderSelection(nodes: SceneNode[], mesh: THREE.Mesh | null) {
  const host = $("#selection");
  if (!nodes.length) {
    host.innerHTML = '<p class="muted">Click a part to inspect it.</p>';
    return;
  }
  const one = nodes.length === 1 ? nodes[0] : null;
  const meshes = mesh ? [mesh] : nodes.flatMap((n) => collectMeshes(n));
  const box = new THREE.Box3();
  let tris = 0;
  let faces = 0;
  let failed = 0;
  const shells = new Set<number>();
  for (const m of meshes) {
    const info = m.userData as MeshInfo;
    m.geometry.boundingBox && box.union(m.geometry.boundingBox.clone().applyMatrix4(viewer.homeOf(m)));
    tris += info.triangles;
    faces += info.faces;
    failed += info.failedFaces;
    shells.add(info.shell);
  }
  const path: string[] = [];
  for (let p = one?.parent; p; p = p.parent) path.unshift(p.name);
  const header = files.active?.model?.header.shells[(meshes[0]?.userData as MeshInfo | undefined)?.shell ?? -1];
  const meshModel = isMesh(files.active?.model?.header.format);
  const look = common(meshes.map((m) => viewer.appearanceOf(m)));
  const color =
    look.color ??
    (header?.color ? "#" + new THREE.Color().setRGB(...header.color, THREE.SRGBColorSpace).getHexString() : null);

  const title = document.createElement("div");
  title.className = "sel-title";
  title.textContent = one ? labelOf(one) : `${fmt.format(nodes.length)} selected`;
  const actions = document.createElement("div");
  actions.className = "sel-actions";
  for (const [label, fn] of [
    ["Focus", () => viewer.fit(undefined, true, meshes)],
    ["Isolate", () => isolate(nodes)],
    ["Hide", () => setVisible(nodes, false)],
  ] as const) {
    const b = document.createElement("button");
    b.className = "ghost small";
    b.textContent = label;
    b.addEventListener("click", fn);
    actions.append(b);
  }
  const references = files.active?.board ? referencesOf(nodes) : [];
  if (references.length) {
    const b = document.createElement("button");
    b.className = "ghost small";
    b.append(markOf("boardview"), "Open in BoardView");
    b.title = `Show ${references.join(", ")} on the circuit board`;
    b.addEventListener("click", () => showBoard(references));
    actions.append(b);
  }
  const table = propsTable([
    ["Path", path.join(" › ") || null],
    ["Instances", meshes.length > 1 ? meshes.length : null],
    ["Unique bodies", shells.size > 1 ? shells.size : null],
    ["Size", dims(box)],
    ...massOf(meshes),
    ["B-rep faces", meshModel ? null : faces],
    ["Triangles", tris],
    ["Failed faces", failed || null],
    ["Transparency", look.opacity !== null && look.opacity < 1 ? `${Math.round((1 - look.opacity) * 100)}%` : null],
    ["STEP shell", !meshModel && meshes.length === 1 && header ? `#${header.stepId}` : null],
  ]);
  if (color && meshes.length === 1) {
    const dt = document.createElement("dt");
    dt.textContent = "Colour";
    const dd = document.createElement("dd");
    dd.innerHTML = `<span class="swatch" style="background:${color}"></span>${color}`;
    table.append(dt, dd);
  }
  host.replaceChildren(title, actions, table, ...(one ? [jobviewPart(one), ...metadata(one, meshes)] : []));
}

viewer.onSelect = (nodes, mesh) => {
  if (files.active) {
    files.active.selNodes = nodes;
    files.active.selMesh = mesh;
    files.active.tree.select(nodes);
  }
  renderSelection(nodes, mesh);
};

onJobviewChange(() => files.active?.selNodes.length && renderSelection(files.active.selNodes, files.active.selMesh));

export async function showBoard(parts: string[]) {
  if (!files.active) return;
  try {
    await invoke("show_board", { path: files.active.path, parts });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true);
  }
}
